// Only loaded by the disposable test server. Exercise the real public reader,
// robots policy, parser, discovery, permission and scheduler code without DNS,
// Azure CLI, network traffic or inference. Do not retain any request payloads.
import dns from 'node:dns/promises'

function table(header, rows) {
  const body = rows.map((row) => '<tr><td>' + row.join('</td><td>') + '</td></tr>').join('')
  return (
    '<table><thead><tr><th>' +
    header.join('</th><th>') +
    '</th></tr></thead><tbody>' +
    body +
    '</tbody></table>'
  )
}
const locations = ['Model', 'Version', 'japaneast']
const openAI = ['gpt-6-luna', 'gpt-live-1', 'gpt-6-terra', 'gpt-6.1-sol', 'gpt-6.2-sol']
const dates = ['Model', 'Version', 'Retirement date']
const services = ['Service', 'Description']
const pages = {
  'what-are-ai-services':
    '<h2>Available Foundry Tools</h2>' +
    table(services, [
      ['<a href="speech-service/">Speech</a>', 'Speech test'],
      ['<a href="language-service/">Language</a>', 'Language test'],
      ['<a href="document-intelligence/">Document Intelligence</a>', 'Read test'],
      ['<a href="example/">Example Service</a>', 'No adapter'],
    ]) +
    '<p>The following tools are scheduled for retirement.</p>' +
    table(services, [['<a href="older-service/">Older Service</a> (retired)', 'Retired test']]),
  'models-sold-directly-by-azure-region-availability':
    '<h2 id="global-standard">Global Standard</h2>' +
    '<h4 id="availability-for-azure-openai-in-foundry-models">OpenAI</h4>' +
    table(
      locations,
      openAI.map((id) => [id, 'v2', '✅']),
    ) +
    '<h4 id="availability-for-other-foundry-models-sold-by-azure">Other</h4>' +
    // The connection editor must work with a version absent from the legacy profile.
    table(locations, [['Microsoft-Decision-9.9', 'v1', '✅']]),
  'model-retirement-schedule':
    '<h3>Azure OpenAI</h3>' +
    table(dates, [
      ['example', 'v2', '2099-01-01'],
      ['gpt-6.2-sol', 'v2', new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10)],
    ]),
  'retired-models':
    '<h2>Azure OpenAI</h2>' +
    table(dates, [['example', 'v1', '2024-01-01']]) +
    '<h2>Microsoft</h2>' +
    table(dates, [['Microsoft-Decision-9.8', 'v1', '2024-01-02']]),
}

export function offlineCatalog() {
  dns.lookup = async (host) => {
    if (host !== 'learn.microsoft.com.') throw Error('試験用の名前解決のみ許可します。')
    return [{ address: '192.1.2.3', family: 4 }]
  }
  return async (url, init) => {
    const { origin, pathname } = new URL(url)
    if (origin === 'https://learn.microsoft.com' && init.method === 'GET') {
      if (pathname === '/robots.txt')
        return new Response('User-agent: *\nAllow: /', { headers: { 'Content-Type': 'text/plain' } })
      const page = pages[pathname.split('/').at(-1)]
      if (page) return new Response(page, { headers: { 'Content-Type': 'text/html' } })
    }
    // After the operator starts the scheduler, prove its first requests occur,
    // but make the fixtures unavailable. Never fabricate completed work.
    if (origin === 'https://prices.azure.com' && pathname === '/api/retail/prices')
      process.send('fixture:prices')
    else if (origin === 'https://setup-fixture.openai.azure.com' && pathname === '/openai/v1/responses')
      process.send('fixture:model')
    else process.send('blocked')
    return new Response(null, { status: 503 })
  }
}
