import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import test, { type TestContext } from 'node:test'
import timers from 'node:timers/promises'
import { crawlCompany } from './companyCrawl.ts'
import { companyResearch, companyTopic } from './companyProfile.ts'
import { limits } from './limits.ts'
import type { CompanyProgress } from './schema.ts'

const profile = { name: '会社概要', url: 'https://profile.demo.com/about', kind: 'html' } as const
const signal = new AbortController().signal
const html = (text: string) => new Response(text, { headers: { 'Content-Type': 'text/html' } })
const pdf = (key: string) => new Response('%PDF-' + key, { headers: { 'Content-Type': 'application/pdf' } })

function site(t: TestContext, pages: Record<string, Response>) {
  const requests: URL[] = []
  // Use a public DNS resolver's IPv6 address only in the lookup stub. HTTP is mocked below.
  t.mock.method(dns, 'lookup', async () => [{ address: '2606:4700:4700::1111', family: 6 }])
  t.mock.method(timers, 'setTimeout', async () => {})
  t.mock.method(globalThis, 'fetch', async (raw: string) => {
    const url = new URL(raw)
    requests.push(url)
    if (url.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /')
    return pages[url.pathname] ?? new Response('', { status: 404 })
  })
  return requests
}

test('子会社と本体の事業を区別し、英語の自社資金調達を根拠とともに記録する', () => {
  const r = companyResearch()
  r.observe({ ...profile, text: '事業内容 通信販売事業を行う子会社の経営管理。' }, 'overview')
  const value = (label: string) => r.assess().profile.find((t) => t.label === label)!
  assert.equal(value('事業モデル').value, 'グループ会社の経営管理')
  r.observe({ ...profile, text: 'A customer raised 3 million dollars.' }, 'funding')
  assert.equal(value('成長段階').value, '不明')
  r.observe({ ...profile, text: 'We raised 3 million dollars.' }, 'funding')
  assert.equal(value('成長段階').value, '資金調達の発表あり')
  assert.equal(value('株式公開').value, '不明')
})

test('上場、規模、事業形態を独立に扱い、会社概要の根拠で更新する', () => {
  const r = companyResearch()
  r.found.add('investors')
  r.observe(
    {
      ...profile,
      name: '事業案内',
      text: 'IPO準備中の企業を支援。上場企業や個人事業主も歓迎します。IR資料があります。',
    },
    'home',
  )
  const initial = r.assess()
  assert.ok(initial.plan.some((p) => p.includes('IR')))
  for (const label of ['事業形態', '株式公開', '成長段階', '従業員規模'])
    assert.equal(initial.profile.find((x) => x.label === label)?.value, '不明')
  const text =
    '商号：株式会社テスト 従業員数（連結） 3,200名 上場市場 東京証券取引所 プライム市場 連結子会社 7社 事業内容 法人向けサービスの提供。'
  r.observe({ ...profile, text }, 'overview')
  const later = r.assess()
  const fact = (label: string) => later.profile.find((x) => x.label === label)!
  assert.equal(fact('株式公開').value, '上場')
  assert.equal(fact('事業形態').value, '株式会社')
  assert.match(fact('従業員規模').value, /3,200名/)
  assert.equal(fact('事業内容').value, '法人向けサービスの提供')
  assert.equal(fact('事業モデル').value, '法人向けサービス')
  assert.equal(fact('組織構成').value, 'グループ経営')
  assert.equal(fact('成長段階').value, '不明')
  for (const x of later.profile.filter((x) => x.confidence !== 'low' && x.label !== '情報公開')) {
    assert.equal(x.url, profile.url)
    assert.ok(text.includes(x.evidence))
  }
})

test('明記された新規上場、上場準備、資金調達と個人事業を区別し、関連する探索を優先する', () => {
  const year = new Date().getFullYear()
  function assess(text: string) {
    const r = companyResearch()
    r.observe({ ...profile, text }, 'overview')
    return r.assess()
  }
  const stage = (text: string) => assess(text).profile.find((x) => x.label === '成長段階')?.value
  assert.equal(
    stage('当社は' + year + '年に東京証券取引所グロース市場に新規上場いたしました。'),
    year + '年に新規上場',
  )
  assert.equal(stage('当社は2004年に東京証券取引所に新規上場いたしました。'), '不明')
  assert.equal(stage('当社は現在、IPO準備中です。'), '上場準備の記載あり')
  assert.equal(stage('弊社はシリーズBで資金調達を実施しました。'), '資金調達の発表あり')
  assert.equal(stage('私たちはスタートアップです。'), 'スタートアップ（自社紹介）')
  assert.ok(assess('当社は現在、IPO準備中です。').boosts.recruiting)
  const solo = assess('私は個人事業主として活動しています。')
  assert.ok(solo.boosts.pricing)
  assert.ok(!solo.boosts.investors)
  assert.equal(solo.profile.find((x) => x.label === '株式公開')?.value, '不明')
  assert.equal(companyTopic('AI利用方針'), 'ai')
  assert.equal(companyTopic('経営方針'), 'principles')
})

test('会社概要の表の行から自社事業を読み、関連会社の表や沿革を混ぜない', () => {
  const r = companyResearch()
  r.observe({ ...profile, text: '個人向けサービス' }, 'home')
  const page = {
    ...profile,
    text: '会社名 株式会社見本\n事業内容法人向けサービスの提供や管理\nグループ会社数 4社\n関連会社\n事業内容：部品加工',
  }
  r.observe(page, 'overview')
  const fact = (label: string) => r.assess().profile.find((p) => p.label === label)?.value
  assert.equal(fact('事業内容'), '法人向けサービスの提供や管理')
  assert.equal(fact('事業モデル'), '法人向けサービス')
  for (const heading of ['グループ会社', '会社沿革', '関係会社一覧', '商号 株式会社別会社']) {
    const unknown = companyResearch()
    unknown.observe(
      { ...profile, text: '商号 株式会社見本\n設立 2020年\n' + heading + '\n事業内容：部品加工' },
      'overview',
    )
    assert.equal(unknown.assess().profile.find((p) => p.label === '事業内容')?.value, '不明')
  }
})

test('会社概要の役員略歴から事業モデルを推定せず、人数には明確な集計日だけを付ける', () => {
  const assess = (suffix: string) => {
    const r = companyResearch()
    r.observe(
      {
        ...profile,
        text:
          '会社名 株式会社見本\n従業員数125名（2025年4月末' +
          suffix +
          '）\n役員紹介\n法人向けの営業を経て、新規事業の立ち上げに参加。',
      },
      'overview',
    )
    return r.assess().profile
  }
  const facts = assess('の連結内訳を集計')
  assert.equal(facts.find((p) => p.label === '事業モデル')?.value, '不明')
  assert.ok(facts.some((p) => p.value === '従業員数125名'))
  assert.ok(assess('現在').some((p) => p.value === '従業員数125名（2025年4月末現在）'))
})

test('英語の会社紹介と資金調達を発見し、個別の求人や一般のプランを経営資料にしない', async (t) => {
  assert.equal(companyTopic('gift_plan.pdf'), undefined)
  assert.equal(companyTopic('integrated-analysis'), undefined)
  assert.equal(companyTopic('financial-data-policy'), undefined)
  assert.equal(companyTopic('Research Group'), undefined)
  assert.equal(companyTopic('series-b'), 'funding')
  const calls = site(t, {
    '/': html(
      '<a href="/careers/strategy">Business Strategy</a><a href="/careers/culture">Culture</a><a href="/company-info/">Corporate Info</a><a href="/series-c">Series C</a>',
    ),
    '/careers/culture': html('企業文化'),
    '/company-info/': html('About<br>Example is a technology company founded in 2020.'),
    '/series-c': html('資金調達'),
  })
  const { summary } = await crawlCompany('https://venture.demo.com', signal, () => {})
  assert.equal(
    calls.some((url) => url.pathname === '/careers/strategy'),
    false,
  )
  assert.equal(
    summary.profile?.find((v) => v.label === '事業内容')?.value,
    'Example is a technology company',
  )
  assert.ok(summary.plan?.some((p) => p.includes('資金調達')))
  assert.ok(!summary.plan?.some((p) => p.includes('IR')))
  assert.equal(summary.read, 4)
})

test('一度の入力で概要からIR資料室に進み、古い決算一覧より中計・価値創造・直近の統合報告書を優先する', async (t) => {
  const year = new Date().getFullYear()
  const archive = Array.from({ length: 50 }, (_, i) => '<a href="/ir/results/' + i + '">決算短信</a>').join(
    '',
  )
  const calls = site(t, {
    '/': html(
      '<a href="/about">会社概要</a><a href="/ir/">IR情報</a><a href="/mission">理念</a>' + archive,
    ),
    '/about': html('会社名 株式会社見本。上場市場 東京証券取引所'),
    '/mission': html('企業理念。'),
    '/ir/': html('<a href="/ir/library/">IRライブラリー</a>'),
    '/ir/library/': html(
      '<a href="/a.pdf">統合報告書 2014</a><a href="/b.pdf">統合報告書 ' +
        year +
        '</a><a href="/ValueCreationStory.pdf">全文</a><a href="/MidtermManagementPlanFY2030.pdf">全文</a>',
    ),
    '/a.pdf': pdf('old'),
    '/b.pdf': pdf('new'),
    '/ValueCreationStory.pdf': pdf('value'),
    '/MidtermManagementPlanFY2030.pdf': pdf('plan'),
  })
  const events: CompanyProgress[] = []
  const { summary } = await crawlCompany(
    'https://survey.demo.com',
    signal,
    (e) => events.push(e),
    async (bytes) => bytes.toString(),
  )
  const paths = calls.map((u) => u.pathname)
  assert.equal(paths.length, limits.company.documents + 2)
  assert.equal(paths[3], '/about')
  assert.ok(paths.indexOf('/b.pdf') < paths.indexOf('/a.pdf'))
  for (const path of ['/b.pdf', '/ValueCreationStory.pdf', '/MidtermManagementPlanFY2030.pdf']) {
    assert.ok(paths.includes(path))
    assert.ok(paths.indexOf(path) < paths.indexOf('/ir/results/0'))
  }
  assert.ok(events.some((e) => e.stage === 'profile'))
  assert.ok(events.some((e) => e.stage === 'collect' && e.profile?.some((p) => p.value === '上場')))
  assert.ok(events.some((e) => e.stage === 'refine'))
  assert.equal(summary.profile?.find((x) => x.label === '情報公開')?.value, 'IR関連情報を掲載')
  assert.ok(summary.documents?.some((d) => d.status === 'pending' && d.reason?.includes('上限')))
  assert.equal(summary.documents?.filter((d) => d.status === 'read').length, summary.read)
})

test('個人サイトでは料金・制作事例を探し、重複、解析失敗、未訪問の外部IR候補を区別する', async (t) => {
  const calls = site(t, {
    '/': html(
      '<a href="/profile">プロフィール</a><a href="/price">料金表</a><a href="/works">制作実績</a><a href="/dup">事例</a><a href="/foo.pdf">PDF</a><a href="https://ir.demo.com/investors/">IR情報</a><a href="https://private.local/ir">IR情報</a><a href="https://ir.demo.com/ir?token=masked">統合報告書</a><a href="https://ir.demo.com/login">IR情報</a>',
    ),
    '/profile': html('私は個人事業主として活動しています。'),
    '/price': html('料金説明'),
    '/works': html('納入事例'),
    '/dup': html('納入事例'),
    '/foo.pdf': pdf('bad'),
  })
  const { summary } = await crawlCompany(
    'https://solo.demo.com',
    signal,
    () => {},
    async () => {
      throw Error('private error')
    },
  )
  assert.ok(calls.every((url) => url.origin === 'https://solo.demo.com'))
  assert.ok(summary.plan?.some((p) => p.includes('料金')))
  assert.ok(!summary.plan?.some((p) => p.includes('IR')))
  assert.equal(summary.read, 4)
  assert.ok(summary.documents?.some((d) => d.status === 'skipped' && d.reason?.includes('重複')))
  assert.ok(summary.documents?.some((d) => d.status === 'failed' && d.reason?.includes('PDF')))
  assert.deepEqual(summary.externalLinks, [{ name: 'IR情報', url: 'https://ir.demo.com/investors/' }])
  assert.doesNotMatch(JSON.stringify(summary), /masked|private error/)
})
