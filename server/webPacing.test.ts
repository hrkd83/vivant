import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import type { Database } from './ledger.ts'
import { initializeWebPacing, webPacing } from './webPacing.ts'
import { shareWebPacing, withSite } from './webTransport.ts'

test('Web取得の待機と取得権を共通台帳で管理する', async (t) => {
  const pg = new PGlite('memory://')
  const db: Database = {
    transaction: (run) => pg.transaction((tx) => run((sql, args) => tx.query(sql, args))),
    close: () => pg.close(),
  }
  t.after(() => db.close())
  await db.transaction(initializeWebPacing)
  const first = webPacing(db)
  const second = webPacing(db)
  const url = new URL('https://www.demo.com/path?private=value')

  await t.test(
    '独立した読取元のうち同一オリジンの取得権を持つのは1件。記録はURLや本文を含まない',
    async () => {
      const a = first(url)
      const b = second(new URL('/another', url))
      const waits = await Promise.all([a.claim(), b.claim()])
      const winner = waits[0] === 0 ? a : b
      assert.deepEqual(waits.sort(), [0, undefined])
      const { rows } = await pg.query<{ origin_hash: string }>('SELECT * FROM vivant_web_pacing')
      assert.equal(rows.length, 1)
      assert.match(String(rows[0].origin_hash), /^[0-9a-f]{64}$/)
      assert.doesNotMatch(JSON.stringify(rows), /demo|private|path|another/)
      const other = second(new URL('https://other.demo.com/'))
      assert.equal(await other.claim(), 0)
      await other.release()
      await winner.record(14_000)
      await winner.release()
      await db.transaction(initializeWebPacing)
      const next = webPacing(db)(url)
      const wait = await next.claim()
      assert.ok(wait > 0 && wait <= 14_000)
      await next.release()
    },
  )

  await t.test('異常終了した処理の期限切れ後に古い取得権で新しい取得権を解除できない', async () => {
    const stale = first(url)
    await stale.claim()
    await pg.exec("UPDATE vivant_web_pacing SET expires_at = 'epoch'")
    const current = second(url)
    await current.claim()
    await stale.release()
    assert.equal(await first(url).claim(), undefined)
    await assert.rejects(stale.record(1))
    await current.record(Infinity)
    await current.release()
    const next = first(url)
    assert.equal(await next.claim(), 60_001)
    await next.release()
  })

  shareWebPacing(first)
  const signal = new AbortController().signal
  const read = (at: URL) => withSite(at, signal, (client) => client.get(at))
  const dnsCalls = t.mock.method(dns, 'lookup', async () => [{ address: '192.1.2.3', family: 4 }])
  const hits = t.mock.method(globalThis, 'fetch', async (raw: string) => {
    const address = new URL(raw)
    assert.equal(address.pathname, '/robots.txt')
    if (address.hostname === 'delay.demo.com') return new Response('User-agent: *\nCrawl-delay: 200')
    if (address.hostname === 'throttle.demo.com')
      return new Response(null, { status: 429, headers: { 'Retry-After': '3600' } })
    if (address.hostname === 'refusal.demo.com') return new Response(null, { status: 403 })
    throw Error('通信失敗')
  })

  await t.test('別の取得元の取得権・待機時間をDNSの前に照会する', async () => {
    const other = second(new URL('https://busy.demo.com/'))
    assert.equal(await other.claim(), 0)
    await assert.rejects(read(new URL('https://busy.demo.com/')), /重複/)
    await other.release()
    await assert.rejects(read(url), /再試行待ち/)
    assert.equal(dnsCalls.mock.callCount(), 0)
  })

  await t.test(
    'Crawl-delay・Retry-After・アクセス拒否と通信障害の待機時間を次の取得元に引き継ぐ',
    async () => {
      for (const name of ['delay', 'throttle', 'failure', 'refusal']) {
        const at = new URL('https://' + name + '.demo.com/')
        await assert.rejects(read(at), /巡回間隔|429|403|Web取得を停止/)
        const next = second(at)
        const wait = await next.claim()
        if (name === 'failure') assert.ok(wait > 50_000 && wait <= 60_000)
        else assert.equal(wait, 60_001)
        await next.release()
      }
      assert.equal(hits.mock.callCount(), 4)
    },
  )

  await t.test('台帳が故障した場合は取得を行わずエラー内容を秘匿する', async () => {
    shareWebPacing(
      webPacing({
        ...db,
        transaction: async () => {
          throw Error('secret')
        },
      }),
    )
    const before = dnsCalls.mock.callCount()
    await assert.rejects(read(new URL('https://dead.demo.com/')), {
      message: 'Web取得の待機時間を台帳と共有できないため停止しました。',
    })
    assert.equal(dnsCalls.mock.callCount(), before)
  })
})
