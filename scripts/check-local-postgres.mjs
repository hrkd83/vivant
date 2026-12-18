// Exercise the pg driver against a disposable PostgreSQL 17 cluster. Never
// accept a connection string or inherited PostgreSQL configuration here.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Conflict, openLedger } from '../server/ledger.ts'
import { change, initial } from '../server/platform.ts'
import { liaisonScope } from '../server/memory.ts'

const env = { PATH: process.env.PATH, LC_ALL: 'C' }
const run = (cmd, args, input) =>
  execFileSync(cmd, args, { env, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
assert.match(run('initdb', ['--version']), /PostgreSQL\) 17\./)
const dir = mkdtempSync('/tmp/vivant-pg-')
const data = join(dir, 'cluster')
const admin = 'test_admin'
const ctl = (...args) => run('pg_ctl', ['-D', data, '-w', ...args])
const sql = (args, input) =>
  run(
    'psql',
    ['-X', '-w', '-h', dir, '-p', '5432', '-U', admin, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', ...args],
    input,
  )
const config = {
  dir: 'memory://',
  dedicatedPg: {
    host: dir,
    port: 5432,
    user: 'vivant_app',
    database: 'vivant',
    ssl: false,
    options: '-c search_path=vivant',
    max: 5,
    connectionTimeoutMillis: 5000,
  },
}
let started = false
let db
try {
  run('initdb', [
    '-D',
    data,
    '-U',
    admin,
    '-E',
    'UTF8',
    '--no-locale',
    '--auth-host=reject',
    '--auth-local=trust',
  ])
  ctl(
    '-l',
    join(dir, 'postgres.log'),
    '-o',
    `-k ${dir} -c listen_addresses='' -c unix_socket_permissions=0700 -p 5432`,
    'start',
  )
  started = true
  // Only the Entra extension is simulated. The roles, grants, locking,
  // schema, data and concurrent transactions use PostgreSQL itself.
  sql(
    [],
    `
    CREATE DATABASE vivant;
    CREATE ROLE azure_pg_admin;
    CREATE TABLE public.test_identity(oid_value text);
    CREATE FUNCTION pg_catalog.pgaadauth_create_principal_with_oid(text,text,text,boolean,boolean)
    RETURNS void LANGUAGE plpgsql AS $$
    BEGIN
      CREATE ROLE vivant_app LOGIN;
      INSERT INTO public.test_identity VALUES ($2);
    END $$;
    CREATE FUNCTION pg_catalog.pgaadauth_list_principals(boolean)
    RETURNS TABLE(rolename text, kind text, objectid text, tenant text, mfa int, admin int)
    LANGUAGE sql AS $$ SELECT 'vivant_app'::text,'service'::text,oid_value,'local'::text,0,0 FROM public.test_identity $$;
  `,
  )
  const setup = (oid) =>
    sql([
      '-v',
      'app_object_id=' + oid,
      '-f',
      fileURLToPath(new URL('../infra/azure/postgres.sql', import.meta.url)),
    ])
  const id = crypto.randomUUID()
  setup(id)
  setup(id)
  assert.throws(() => setup(crypto.randomUUID()), /Unexpected identity/)
  db = await openLedger(config)
  await assert.rejects(openLedger(config), /別のVivant/)
  await db.change('init', 0, initial)
  const mutate = async (cmd) =>
    db.change(crypto.randomUUID(), (await db.read()).seq, (state) => change(state, cmd))
  const target = (await mutate({ action: 'newThread' })).events[0].target
  const scope = liaisonScope({ model: 'test', target })
  const write = (index) =>
    db.memory.append(scope, 0, [
      {
        role: 'user',
        source: index % 2 ? 'text' : 'voice',
        session: 'local',
        index,
        text: '発言' + index,
      },
    ])
  // Parallel transactions and a second copy of each entry.
  await Promise.all(Array.from({ length: 202 }, (_, i) => write(i % 101)))
  const latest = await db.memory.read(scope, 80)
  assert.equal(latest.entries.length, 80)
  assert.equal(latest.hasMore, true)
  const earlier = await db.memory.read(scope, 80, latest.entries[0].id)
  assert.equal(earlier.entries.length, 21)
  assert.equal(earlier.hasMore, false)
  const all = earlier.entries.concat(latest.entries)
  assert.equal(new Set(all.map((x) => x.text)).size, 101)
  assert.ok(all.every((x, i) => !i || x.id > all[i - 1].id))
  await mutate({ action: 'renameThread', target, title: '引き継ぎ' })
  await db.close()
  db = await openLedger(config)
  assert.equal((await db.read()).state.threads[0].title, '引き継ぎ')
  assert.deepEqual(await db.memory.read(scope, 80), latest)
  await mutate({ action: 'archiveThread', target, archived: true })
  await assert.rejects(write(101), Conflict)
  await mutate({ action: 'archiveThread', target, archived: false })
  await Promise.all([db.memory.clear(scope, 0), write(101).catch((e) => assert.ok(e instanceof Conflict))])
  await assert.rejects(write(102), Conflict)
  assert.equal((await db.memory.read(scope)).entries.length, 0)
  console.log(
    'PostgreSQL 17で初期SQL、ID不一致拒否、二重起動拒否、101件の音声・テキストの並行追記と再送、ページング、再起動、アーカイブと消去を確認しました。Entra拡張は模擬です。',
  )
} finally {
  if (db) await db.close()
  if (started) ctl('-m', 'fast', 'stop')
  rmSync(dir, { recursive: true, force: true })
}
