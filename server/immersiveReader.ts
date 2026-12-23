import { cognitiveResource } from './azure.ts'
import { serviceOperations } from './azureServices.ts'
import { paths } from './pluginRoute.ts'

type Credential = { url: string; headers: Record<string, string> }
type Session = { subdomain: string; token: string }
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i

// Reader's iframe consumes an Entra token in the browser. Only the dedicated
// Reader identity can issue a launch session. Keep the token out of HTTP
// headers, connection checks and serialized credentials.
const sessions = new WeakMap<Credential['headers'], Session>()

function readerSubdomain(url: string) {
  const name = process.env.VIVANT_READER_SUBDOMAIN?.toLowerCase()
  if (
    !name ||
    !/^(?!xn--)[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/.test(name) ||
    url !== 'https://' + name + '.cognitiveservices.azure.com' + paths.immersiveReader
  )
    throw Error('Immersive Reader のサブドメインを確認してください。')
  return name
}

export async function readerCredential(url: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const subdomain = readerSubdomain(url)
  const {
    VIVANT_READER_TENANT_ID: tenant,
    VIVANT_READER_CLIENT_ID: client,
    VIVANT_READER_CLIENT_SECRET: secret,
  } = process.env
  if (
    !tenant ||
    !guid.test(tenant) ||
    !client ||
    !guid.test(client) ||
    client.toLowerCase() === process.env.AZURE_CLIENT_ID?.toLowerCase() ||
    !secret ||
    !/^[!-~]{1,32768}$/.test(secret)
  )
    throw Error('Immersive Reader 専用の Microsoft Entra ID の設定を確認してください。')
  const timeout = AbortSignal.timeout(15_000)
  try {
    const response = await fetch('https://login.microsoftonline.com/' + tenant + '/oauth2/v2.0/token', {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: client,
        client_secret: secret,
        scope: cognitiveResource + '/.default',
      }),
      headers: { Accept: 'application/json' },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: 'error',
      credentials: 'omit',
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw Error()
    }
    const data = await response.json()
    signal?.throwIfAborted()
    if (
      data.error ||
      data.token_type?.toLowerCase() !== 'bearer' ||
      typeof data.access_token !== 'string' ||
      !/^[!-~]{1,32768}$/.test(data.access_token) ||
      !Number.isSafeInteger(Number(data.expires_in)) ||
      Number(data.expires_in) <= 0
    )
      throw Error()
    const headers: Record<string, string> = {}
    sessions.set(headers, { subdomain, token: data.access_token })
    return { url, model: serviceOperations.immersiveReader.id, headers }
  } catch {
    signal?.throwIfAborted()
    throw Error('Immersive Reader 専用の認証情報を取得できません。')
  }
}

export function readerSession({ url, headers }: Credential): Session {
  const session = sessions.get(headers)
  sessions.delete(headers)
  if (!session || session.subdomain !== readerSubdomain(url))
    throw Error('Immersive Reader の接続を確認してください。')
  return session
}

// Check availability without sending a document. Azure checks the Reader
// permission when the browser submits the actual text at launch.
export async function probeReader(auth: Credential, signal: AbortSignal, send: typeof fetch) {
  signal.throwIfAborted()
  readerSession(auth)
  const response = await send(auth.url, {
    method: 'GET',
    headers: { Accept: 'text/html' },
    signal,
    credentials: 'omit',
    redirect: 'error',
  })
  try {
    if (response.status !== 200 || !/^text\/html\b/i.test(response.headers.get('content-type') ?? ''))
      throw Error('Immersive Reader の画面を取得できません。')
  } finally {
    await response.body?.cancel().catch(() => {})
  }
}
