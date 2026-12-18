// Refresh the bundled fallback using only Microsoft Learn. Runtime refreshes
// follow the same validation and do not modify source files.
import { writeFile } from 'node:fs/promises'
import { fetchOfficialCatalog } from '../server/officialCatalog.ts'
const catalog = await fetchOfficialCatalog(AbortSignal.timeout(30_000))
await writeFile(
  new URL('../server/officialCatalogSnapshot.json', import.meta.url),
  JSON.stringify(catalog) + '\n',
)
console.log(
  catalog.asOf,
  catalog.models.length,
  'models,',
  catalog.models.filter((m) => m.globalStandard).length,
  'Global Standard',
)
