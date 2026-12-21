import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import { EventEmitter } from 'node:events'
import https from 'node:https'
import { Readable } from 'node:stream'
import test, { type TestContext } from 'node:test'
import { crc32, deflateRawSync } from 'node:zlib'
import { companyPdfIssue, extractCompanyPdf, extractSource } from './narrativeSources.ts'

const signal = new AbortController().signal
function local(name: string, content: Buffer | string) {
  return extractSource(
    { name, bytes: typeof content === 'string' ? Buffer.from(content) : content },
    signal,
  )
}

function archive(files: Record<string, string>, inflate = 0) {
  const entries: Buffer[] = [],
    directory: Buffer[] = []
  let pos = 0
  for (const [file, xml] of Object.entries(files)) {
    const name = Buffer.from(file),
      text = Buffer.from(xml),
      data = deflateRawSync(text)
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(8, 8)
    header.writeUInt32LE(crc32(text), 14)
    header.writeUInt32LE(data.length, 18)
    header.writeUInt32LE(text.length + inflate, 22)
    header.writeUInt16LE(name.length, 26)
    const index = Buffer.alloc(46)
    index.writeUInt32LE(0x02014b50)
    index.writeUInt16LE(20, 4)
    header.copy(index, 6, 4, 30)
    index.writeUInt32LE(pos, 42)
    directory.push(index, name)
    entries.push(header, name, data)
    pos += header.length + name.length + data.length
  }
  const end = Buffer.alloc(22),
    dir = Buffer.concat(directory)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(directory.length / 2, 8)
  end.writeUInt16LE(directory.length / 2, 10)
  end.writeUInt32LE(dir.length, 12)
  end.writeUInt32LE(pos, 16)
  return Buffer.concat([...entries, dir, end])
}

function pdf(text = 'Mission') {
  const body = 'BT /F1 12 Tf 10 50 Td (' + text + ') Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + body.length + ' >>\nstream\n' + body + '\nendstream',
  ]
  let doc = '%PDF-1.4\n',
    xref = 'xref\n0 6\n0000000000 65535 f \n'
  for (const [i, part] of objects.entries()) {
    xref += String(doc.length).padStart(10, '0') + ' 00000 n \n'
    doc += String(i + 1) + ' 0 obj\n' + part + '\nendobj\n'
  }
  return Buffer.from(
    doc + xref + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + doc.length + '\n%%EOF\n',
  )
}

test('企業PDFは装飾文字由来の制御文字で資料全体を棄却せず、本文由来の改ページを無視する', async () => {
  const text = await extractCompanyPdf(pdf('One\\001Two\\014Three'), signal)
  assert.equal(text, 'One Two Three')
  assert.doesNotMatch(text, /[\x00-\x08\x0b-\x1f\x7f]/)
})

test('企業PDFには資料アップロードと異なる容量上限を表示し、任意のエラー原文は伏せる', async () => {
  const issue = async (data: Buffer) => {
    try {
      await extractCompanyPdf(data, signal)
    } catch (error) {
      return companyPdfIssue(error)
    }
    assert.fail('解析が失敗するはずの資料です。')
  }
  assert.match(await issue(Buffer.alloc(16 * 1024 * 1024 + 1)), /16 MiB/)
  assert.match(await issue(Buffer.from('not a pdf')), /開けません/)
  assert.match(await issue(Buffer.from('%PDF-1.4\nstream\nx\x9cbroken', 'latin1')), /圧縮データ/)
  assert.doesNotMatch(companyPdfIssue(new Error('非公開情報')), /非公開情報/)
})

test('PDF text layer, UTF-8, CSV and Shift-JIS uploads are decoded locally', async () => {
  assert.equal((await local('mission.pdf', pdf())).text, 'Mission')
  assert.equal((await local('社史.MD', '沿革\r\n\r\n成り立ち')).text, '沿革\n\n成り立ち')
  assert.equal((await local('目標.csv', Buffer.from('82a02c82a2', 'hex'))).text, 'あ,い')
})

test('手動PDFの確認は原本を送信せず、補完が必要な場合だけReadまたはLayoutを提案する', async (t) => {
  const scan = { name: 'message.pdf', bytes: pdf('') }
  const annual = { name: '財務諸表.pdf', bytes: pdf('Q1') }
  const read = t.mock.fn(async () => '画像から抽出')
  const analyze = t.mock.fn(async (_: Buffer, __: AbortSignal, plan: { model: string; pages: string }) =>
    plan.model === 'read' ? '画像から抽出' : 'Q1\n売上 | 10',
  )
  const preview = await extractSource(scan, t.signal, 'preview')
  assert.equal(preview.text, '')
  assert.deepEqual(preview.analysis, { model: 'read', pages: '1-10', status: 'pending' })
  const grid = await extractSource(annual, t.signal, 'preview')
  assert.equal(grid.text, 'Q1')
  assert.deepEqual(grid.analysis, { model: 'layout', pages: '1', status: 'pending' })
  assert.equal((await extractSource(annual, t.signal, read)).text, 'Q1')
  assert.equal(read.mock.callCount(), 0)
  const prose = { name: '財務諸表.pdf', bytes: pdf('Our mission.') }
  assert.equal((await extractSource(prose, t.signal, { analyze })).text, 'Our mission.')
  assert.equal(analyze.mock.callCount(), 0)
  const scanned = await extractSource(scan, t.signal, { analyze })
  assert.equal(scanned.text, '画像から抽出')
  const result = await extractSource(annual, t.signal, { analyze })
  assert.equal(result.text, 'Q1\n売上 | 10')
  assert.deepEqual(result.analysis, { model: 'layout', pages: '1', status: 'used' })
  assert.deepEqual(
    analyze.mock.calls.map((c) => c.arguments[2]),
    [
      { model: 'read', pages: '1-10' },
      { model: 'layout', pages: '1' },
    ],
  )
})

test('手動PDFの原本送信は形式・容量制限を維持し、解析失敗時は元の本文を残す', async (t) => {
  const analyze = t.mock.fn(async () => {
    throw Error('機密を含む応答')
  })
  const input = { name: 'doc.pdf', bytes: pdf('Q1') }
  await assert.rejects(extractSource({ ...input, bytes: Buffer.from('bad') }, t.signal, { analyze }))
  await assert.rejects(
    extractSource({ ...input, bytes: Buffer.alloc(8 * 1024 * 1024 + 1) }, t.signal, { analyze }),
    /8 MiB/,
  )
  assert.equal(
    (await extractSource({ name: 'doc.txt', bytes: Buffer.from('本文') }, t.signal, { analyze })).text,
    '本文',
  )
  assert.equal(analyze.mock.callCount(), 0)
  const result = await extractSource(input, t.signal, { analyze })
  assert.equal(result.text, 'Q1')
  assert.equal(result.analysis?.status, 'failed')
  assert.ok(!JSON.stringify(result).includes('機密'))
  const blank = { ...input, bytes: pdf('') }
  await assert.rejects(extractSource(blank, t.signal, { analyze }), /資料を読み取れません/)
  await assert.rejects(extractSource(blank, t.signal, { analyze: async () => 'x'.repeat(40001) }), /40,000/)
})

test('HTML extraction drops non-visible markup, hidden CSS, comments, scripts and templates', async () => {
  const html =
    '<head><title>secret</title><style>.x,#y {display: none !important;}</style></head>' +
    '<body><p>地域と<b>つくる</b>。</p><!--secret--><script>secret</script><iframe src="https://foo.com">secret</iframe>' +
    '<div hidden>secret</div><div class="x">secret</div><div id="y">secret</div>' +
    '<div style="opacity: 0;">secret</div><span aria-hidden="true">secret</span><template>secret</template></body>'
  assert.equal((await local('index.html', html)).text, '地域とつくる。')
})

test('Office reads only body text and spreadsheet values, not instructions, notes or formulas', async () => {
  const word = archive({
    'word/document.xml':
      '<w:document><w:p><w:r><w:t>約束</w:t></w:r><w:r><w:rPr><w:vanish/></w:rPr><w:t>secret</w:t></w:r></w:p></w:document>',
    'word/comments.xml': '<w:t>secret</w:t>',
  })
  assert.equal((await local('社是.docx', word)).text, '約束')
  const deck = archive({
    'ppt/slides/slide10.xml': '<a:p><a:t>行動</a:t></a:p>',
    'ppt/slides/slide2.xml': '<a:p><a:t>理念</a:t></a:p>',
    'ppt/notesSlides/notesSlide2.xml': '<a:t>secret</a:t>',
  })
  assert.match((await local('設立.pptx', deck)).text, /^理念\s+行動$/)
  const book = archive({
    'xl/_rels/workbook.xml.rels':
      '<Relationships><Relationship Id="rId2" Target="/xl/worksheets/sheet8.xml"/></Relationships>',
    'xl/workbook.xml':
      '<workbook><sheets><sheet sheetId="12" state="veryHidden" r:id="rId2"/></sheets></workbook>',
    'xl/worksheets/sheet8.xml':
      '<worksheet><row><c t="inlineStr"><is><t>secret</t></is></c></row></worksheet>',
    'xl/worksheets/sheet1.xml':
      '<worksheet><row><c t="s"><v>0</v></c><c><f>secret</f><v>100</v></c></row><row hidden="1"><c><v>secret</v></c></row></worksheet>',
    'xl/sharedStrings.xml': '<sst><si><t>成長</t></si></sst>',
  })
  assert.equal((await local('計画.xlsx', book)).text, '成長\t100')
})

test('five selected materials can be processed in parallel, retaining separate results', async () => {
  const rows = ['会社理念', '大切なこと', '使命', '経営計画', '創業の思い']
  const results = await Promise.all(rows.map((s, i) => local(String(i) + '.txt', s)))
  assert.deepEqual(
    results.map((s) => s.text),
    rows,
  )
})

test('oversized, empty, malformed and cancelled uploads are rejected', async () => {
  await assert.rejects(
    local('a.docx', archive({ 'word/document.xml': '<t>data</t>' }, 32 * 1024 * 1024)),
    /32 MiB/,
  )
  await assert.rejects(
    local('a.docx', archive({ 'word/document.xml': '<!DOCTYPE x SYSTEM "file:///tmp/x"><t>data</t>' })),
    /読み取れません/,
  )
  await assert.rejects(local('a.pdf', Buffer.alloc(8 * 1024 * 1024 + 1)), /8 MiB/)
  await assert.rejects(local('a.txt', 'あ'.repeat(40001)), /40,000/)
  await assert.rejects(local('a.txt', ' '), /本文/)
  await assert.rejects(local('a.xlsm', 'foo'), /PDF/)
  await assert.rejects(local('../a.txt', 'foo'), /PDF/)
  await assert.rejects(extractSource({ name: 'a.pdf', bytes: pdf() }, AbortSignal.abort()), {
    name: 'AbortError',
  })
})

type Reply = { status: number; headers: Record<string, string>; body?: string }
function network(t: TestContext, dnsSteps: string[][], responses: Reply[] = []) {
  const lookups: string[] = [],
    calls: https.RequestOptions[] = []
  t.mock.method(dns, 'lookup', async (hostname: string) => {
    lookups.push(hostname)
    return (dnsSteps.shift() ?? []).map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))
  })
  t.mock.method(https, 'request', (opts: https.RequestOptions, done: (res: Readable) => void) => {
    calls.push(opts)
    const response = responses.shift()
    assert.ok(response)
    return Object.assign(new EventEmitter(), {
      end() {
        done(
          Object.assign(Readable.from([Buffer.from(response.body ?? '')]), {
            headers: response.headers,
            statusCode: response.status,
          }),
        )
      },
    })
  })
  return { lookups, calls }
}
const page = { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: '<p>社是</p>' }
const redirect = (location: string) => ({ status: 302, headers: { location } })
const address = '93.184.216.34'
const remote = (url: string) => extractSource({ url }, signal)

test('手動の公開URLは実際に取得したPDFだけを補完し、本文と出典URLを保持する', async (t) => {
  const bytes = pdf('Q1')
  network(
    t,
    [[address], [address]],
    [page, { status: 200, headers: { 'content-type': 'application/pdf' }, body: bytes.toString() }],
  )
  const analyze = t.mock.fn(async (_: Buffer, __: AbortSignal, plan: { model: string; pages: string }) =>
    plan.model === 'layout' ? 'Q1 Results' : 'Other',
  )
  const html = await extractSource({ url: 'https://example.org/letter.pdf' }, t.signal, { analyze })
  assert.equal(html.text, '社是')
  assert.equal(analyze.mock.callCount(), 0)
  const url = 'https://example.org/financial-results'
  const result = await extractSource({ url }, t.signal, { analyze })
  assert.equal(result.text, 'Q1 Results')
  assert.equal(result.url, url)
  assert.equal(analyze.mock.callCount(), 1)
  assert.deepEqual(analyze.mock.calls[0].arguments[0], bytes)
  assert.deepEqual(analyze.mock.calls[0].arguments[2], { model: 'layout', pages: '1' })
})

test('public HTTPS pins DNS to a socket IP, validates TLS for the original domain, rechecks redirects', async (t) => {
  const { lookups, calls } = network(
    t,
    [[address], ['2606:4700:4700::1111']],
    [redirect('https://www.example.org/about?lang=ja#x'), page],
  )
  const doc = await remote('https://example.org')
  assert.deepEqual(doc, { name: 'about', url: 'https://www.example.org/about?lang=ja', text: '社是' })
  assert.deepEqual(lookups, ['example.org.', 'www.example.org.'])
  assert.equal(calls[0].hostname, address)
  assert.equal(calls[1].hostname, '2606:4700:4700::1111')
  for (const [i, opts] of calls.entries()) {
    assert.equal(opts.servername, lookups[i].slice(0, -1))
    assert.equal(opts.rejectUnauthorized, true)
    assert.equal(opts.agent, false)
    assert.equal(opts.port, 443)
  }
})

test('URLs with credentials, private hostnames, IP literals or unsafe schemes fail before DNS', async (t) => {
  const { lookups, calls } = network(t, [])
  for (const url of [
    'file:///etc/passwd',
    'http://foo.com',
    'https://foo.com:444',
    'https://user:pw@foo.com',
    'https://foo.com?token=a',
    'https://foo.com?a=b&sig=xyz',
    'https://intranet',
    'https://dev.local',
    'https://metadata.google.internal',
    'https://foo.privatelink.database.windows.net',
    'https://localhost',
    'https://127.1',
    'https://0x7f000001',
    'https://[::1]/',
  ]) {
    await assert.rejects(remote(url), /公開HTTPS/)
  }
  assert.equal(lookups.length, 0)
  assert.equal(calls.length, 0)
})

test('any non-public result, including mixed DNS, IPv4-mapped IPv6 and cloud metadata, is blocked', async (t) => {
  const ips = [
    '0.0.0.0',
    '127.0.0.1',
    '10.0.0.2',
    '172.22.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '168.63.129.16',
    '100.100.100.200',
    '192.0.2.13',
    '224.0.0.1',
    '::1',
    '::ffff:127.0.0.1',
    'fe80::1',
    'fd00::1',
    '2001:db8::1',
    '2002:0a00:0001::1',
    '64:ff9b::a00:1',
    '3fff::100',
  ]
  const { calls } = network(
    t,
    ips.map((ip) => [address, ip]),
  )
  for (const ip of ips) await assert.rejects(remote('https://example.org'), /公開HTTPS/, ip)
  assert.equal(calls.length, 0)
})

test('same-host redirect cannot rebind DNS; oversized and compressed responses fail closed', async (t) => {
  const { calls } = network(
    t,
    [[address], ['127.0.0.1'], [address], [address]],
    [
      redirect('/new'),
      { ...page, headers: { ...page.headers, 'content-length': '10000000' } },
      { ...page, headers: { ...page.headers, 'content-encoding': 'gzip' } },
    ],
  )
  await assert.rejects(remote('https://example.org'), /公開HTTPS/)
  assert.equal(calls.length, 1)
  await assert.rejects(remote('https://example.org'), /8 MiB/)
  await assert.rejects(remote('https://example.org'), /公開HTTPS/)
})
