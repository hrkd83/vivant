// Billable, explicit opt-in only. Use a new Compose database, not a workspace.
// node scripts/check-foundry-call.mjs --real <isolated-port>
import { chromium } from 'playwright-core'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const port = Number(process.argv[3])
if (
  process.argv[2] !== '--real' ||
  !Number.isInteger(port) ||
  port < 1024 ||
  port > 65535 ||
  [4317, 4318].includes(port)
) {
  throw Error('課金を伴う実接続です。--real と空の検証環境の専用ポートを指定してください。')
}
const origin = 'http://127.0.0.1:' + port
const model = 'vivant-text'
const keyword = /ひまわり|ヒマワリ|向日葵/u
const question =
  '今回の会話で選んだ花はヒマワリです。あとで音声で聞くので覚えてください。まず選んだ花の名前だけ答えてください。'
const spoken = 'ハヤト、飲み物は紅茶にします。さっきチャットで私が選んだ花の名前は、何でしたか？'
const drink = /紅茶|こうちゃ|コウチャ/u
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) =>
    ['PATH', 'HOME', 'LANG', 'TMPDIR', 'TEMP', 'TMP'].includes(name),
  ),
)
const dir = await mkdtemp(join(tmpdir(), 'vivant-live-test-'))
let page,
  browser,
  step = '初期状態の確認'
const http = {}
const check = (ok, message) => {
  if (!ok) throw new Error(message)
}
async function read(memory = false) {
  const options = memory
    ? {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Vivant': 'local', Origin: origin },
        body: JSON.stringify({ action: 'read', model }),
      }
    : {}
  const response = await fetch(origin + (memory ? '/api/memory' : '/api/state'), {
    ...options,
    signal: AbortSignal.timeout(6000),
    redirect: 'error',
  })
  check(response.ok, '状態取得エラー')
  return response.json()
}
const textOf = (entries, source, role) =>
  entries
    .filter((x) => x.source === source && x.role === role)
    .map((x) => x.text)
    .join('')
    .replace(/\s/g, '')
const stop = async () => {
  const end = page?.getByRole('button', { name: '通話を終了', exact: true })
  if (await end?.isVisible()) await end.click({ timeout: 2000 })
}
try {
  const initial = await read()
  check(
    initial.runtime === 'local' &&
      initial.seq === 1 &&
      initial.hayato?.state === 'ready' &&
      initial.state.assignments.length === 0 &&
      !initial.state.threads?.length &&
      initial.state.chat.length === 0 &&
      !initial.state.trash?.length &&
      !Object.keys(initial.threadActivity).length,
    '新規DBが必要です',
  )
  check(
    initial.organization?.model === model &&
      initial.organization.voice &&
      initial.voice?.configured &&
      initial.endpoints.some((e) => e.id === model) &&
      initial.defaults.secretary === model,
    '既定のテキスト・音声モデルを確認してください',
  )
  const empty = await read(true)
  check(
    empty.epoch === 0 && empty.entries.length === 0 && !empty.summary && !empty.handoff,
    '履歴があるため中止',
  )
  step = 'テスト音声の生成'
  const aiff = join(dir, 'test.aiff'),
    wav = join(dir, 'test.wav')
  const settings = { env, stdio: 'ignore', timeout: 10000 }
  execFileSync('/usr/bin/say', ['-v', 'Kyoko', '-r', '170', '-o', aiff, spoken], settings)
  execFileSync('/usr/bin/afconvert', ['-f', 'WAVE', '-d', 'LEI16@48000', '-c', '1', aiff, wav], settings)
  const sample = await readFile(wav)
  check(sample.length > 48000 && sample.length < 2000000, '合成音声の長さが不正です')
  step = 'ブラウザ起動'
  browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
    headless: true,
    env,
    args: ['--mute-audio', '--use-fake-device-for-media-stream', '--disable-background-networking'],
  })
  page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1420, height: 940 } })
  page.setDefaultTimeout(12000)
  await page
    .context()
    .route('**/*', (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    )
  page.on('dialog', (d) => d.dismiss())
  page.on('response', (r) => {
    const u = new URL(r.url())
    if (
      u.origin === origin &&
      ['/api/command', '/api/voice', '/api/voice/advice', '/api/memory'].includes(u.pathname)
    ) {
      http[u.pathname] = r.status()
    }
  })
  // Substitute the outgoing track only. No microphone permission or physical
  // input is needed. Observe Live's actual data channel and inbound RTP.
  await page.addInitScript(async (base64) => {
    const stats = (window.vivantProbe = { input: '', output: '', peak: 0, energy: 0, packets: 0 })
    let audio
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext({ sampleRate: 48000 })
      await context.resume()
      const sink = context.createMediaStreamDestination()
      audio = context.createBufferSource()
      audio.buffer = await context.decodeAudioData(
        Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)).buffer,
      )
      audio.connect(sink)
      return sink.stream
    }
    const make = RTCPeerConnection.prototype.createDataChannel
    RTCPeerConnection.prototype.createDataChannel = function (...args) {
      const ch = make.apply(this, args)
      ch.addEventListener('open', () => {
        audio.start(audio.context.currentTime + 0.6)
        stats.open = true
      })
      ch.addEventListener('message', ({ data }) => {
        const m = JSON.parse(data)
        if (m.type === 'session.input_transcript.delta') stats.input += m.delta
        if (m.type === 'session.output_transcript.delta') stats.output += m.delta
      })
      const timer = setInterval(async () => {
        if (this.connectionState === 'closed') return clearInterval(timer)
        const reports = await this.getStats()
        reports.forEach((r) => {
          if (r.type !== 'inbound-rtp' || r.kind !== 'audio') return
          stats.peak = Math.max(stats.peak, r.audioLevel || 0)
          stats.energy = Math.max(stats.energy, r.totalAudioEnergy || 0)
          stats.packets = Math.max(stats.packets, r.packetsReceived || 0)
        })
      }, 80)
      return ch
    }
  }, sample.toString('base64'))
  step = 'テキスト会話'
  await page.goto(origin + '/#liaison/general')
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.getByLabel('連絡官への相談', { exact: true }).fill(question)
  const [answer] = await Promise.all([
    page.waitForResponse((r) => r.url() === origin + '/api/command', { timeout: 45000 }),
    button('連絡官に送る').click(),
  ])
  check(answer.ok(), 'テキスト応答エラー')
  const history = await read(true)
  check(keyword.test(textOf(history.entries, 'text', 'assistant')), 'テキスト回答の内容を確認できません')
  console.log('テキストの質問と回答を保存。花の名前が一致しました。')
  step = '音声の開始'
  await button('続きから話す').click()
  const deadline = Date.now() + 40000
  let success = false
  try {
    while (Date.now() < deadline) {
      await wait(300)
      const metrics = await page.evaluate(() => window.vivantProbe)
      if (http['/api/voice'] >= 400) break
      if (metrics.open) step = 'WebRTC音声の受信'
      if (
        metrics.input &&
        keyword.test(metrics.output.replace(/\s/g, '')) &&
        metrics.energy > 0.00001 &&
        metrics.packets > 5
      ) {
        success = true
        await wait(1500)
        break
      }
      if (!(await button('通話を終了').isVisible())) break
    }
  } finally {
    await stop()
  }
  const m = await page.evaluate(() => window.vivantProbe)
  console.log('WebRTC', {
    open: !!m.open,
    input: !!m.input,
    output: !!m.output,
    keyword: keyword.test(m.output.replace(/\s/g, '')),
    peak: m.peak,
    energy: m.energy,
    packets: m.packets,
  })
  check(success, '音声応答を確認できません')
  step = '音声とテキストの履歴確認'
  let saved = false
  for (let i = 0; i < 12; i++) {
    const { entries } = await read(true)
    if (
      drink.test(textOf(entries, 'voice', 'user')) &&
      keyword.test(textOf(entries, 'voice', 'assistant')) &&
      keyword.test(textOf(entries, 'text', 'assistant'))
    ) {
      saved = true
      break
    }
    await wait(350)
  }
  check(saved, '音声履歴の保存を確認できません')
  await page.reload()
  await page.locator('.chat-log').getByText(question, { exact: true }).waitFor()
  step = '再読み込み後の音声からテキストへの引き継ぎ'
  await page
    .getByLabel('連絡官への相談', { exact: true })
    .fill('さっきの音声で私が選んだ飲み物の名前だけ教えてください。')
  const [followup] = await Promise.all([
    page.waitForResponse((r) => r.url() === origin + '/api/command', { timeout: 45000 }),
    button('連絡官に送る').click(),
  ])
  check(followup.ok(), '通話後のテキスト応答エラー')
  const last = (await read(true)).entries.findLast((e) => e.source === 'text' && e.role === 'assistant')
  check(last && drink.test(last.text.replace(/\s/g, '')), '飲み物の回答を確認できません')
  console.log('テキスト→音声→再読み込み→テキストで2つの答えが一致し、両方の履歴が保存されました。', http)
} catch {
  console.error('検証失敗', step, http)
  process.exitCode = 1
} finally {
  await stop().catch(() => {})
  await browser?.close()
  await rm(dir, { recursive: true, force: true })
}
