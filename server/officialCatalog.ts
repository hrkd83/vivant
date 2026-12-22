import { parse, type DefaultTreeAdapterMap } from 'parse5'
import { definitions, versionedModel } from './modelCatalog.ts'
import { modelKey } from './foundryCatalog.ts'
import type { OfficialCatalog } from './schema.ts'
import { ReadIssue, target, withSite } from './webTransport.ts'
import { content, elements } from './learnTables.ts'
import { readAzureServices } from './azureServiceCatalog.ts'
import { pageInfo } from './webDocument.ts'

const learn = 'https://learn.microsoft.com/en-us/azure/foundry/'
const sources = [
  learn + 'foundry-models/concepts/models-sold-directly-by-azure-region-availability',
  learn + 'openai/concepts/model-retirement-schedule',
  learn + 'openai/concepts/retired-models',
]
const openAISection = 'availability-for-azure-openai-in-foundry-models'
const globalSections = new Set([openAISection, 'availability-for-other-foundry-models-sold-by-azure'])
type Node = DefaultTreeAdapterMap['node']
type Model = OfficialCatalog['models'][number]
type AvailabilityRef = [position: string, id: string, version: string, region: string, mark: string]
export const offeringKey = (type: string, version: string, region: string) =>
  JSON.stringify([type, version, region])
// Row references belong to this fetch only. Do not mix them into the merged
// historical registry where a row from an old edition could look current.
type Evidence = {
  tables: Map<string, { heading: string; section: string; subsection: string; columns: string[] }>
  availability: Map<string, Map<string, AvailabilityRef>>
  retirement: Map<string, [string, string, string, string]>
}
const evidence = new WeakMap<OfficialCatalog, Evidence>()
export const catalogEvidence = (data: OfficialCatalog) => evidence.get(data)
type RecordEntry = {
  model: Model
  offerings: Map<string, { type: string; version: string; regions: Set<string> }>
  listed: Set<string>
  dates: Map<string, Set<string>>
}

function invalid(): never {
  throw new ReadIssue('Microsoft Learn のモデル一覧の形式を確認できません。前回の情報を保持します。')
}

function* tables(root: Node, availability = false) {
  let number = 0
  let section = '',
    subsection = '',
    heading = '',
    subheading = ''
  for (const node of elements(root, ['h2', 'h3', 'h4', 'table'])) {
    const id = node.attrs.find((a) => a.name === 'id')?.value || ''
    if (node.tagName === 'h2') {
      section = id
      heading = content(node).trim()
      subsection = subheading = ''
    } else if (node.tagName === 'h3' || node.tagName === 'h4') {
      subsection = id
      subheading = content(node).trim()
    } else {
      // Learn renders one table per tab, including hidden regions. If a
      // document is truncated partway through a tab group, fail the refresh.
      const sectionNode = node.parentNode
      const group = sectionNode && 'parentNode' in sectionNode ? sectionNode.parentNode : null
      if (
        group &&
        'attrs' in group &&
        group.attrs.some((a) => a.name === 'class' && a.value === 'tabGroup') &&
        availability
      ) {
        const tabs = [...elements(group, ['a'])].filter((a) =>
          a.attrs.some((x) => x.name === 'role' && x.value === 'tab'),
        )
        const panels = [...elements(group, ['section'])]
        if (tabs.length !== panels.length) invalid()
        for (const panel of panels) {
          const count = [...elements(panel, ['table'])].length
          // Learn explicitly marks some Data Zone tabs as unavailable. An
          // empty or truncated panel is not evidence of non-availability.
          if (count !== 1 && (count || content(panel).trim() !== 'Not available')) invalid()
        }
      }
      const [header, ...rows] = Array.from(elements(node, ['tr']), (row) =>
        Array.from(elements(row, ['td', 'th']), (cell) => content(cell).trim()),
      )
      yield { number: ++number, section, subsection, heading, subheading, header, rows }
    }
  }
}

function dateOf(value: string) {
  const clean = value.replace(/\s+/g, ' ')
  if (!/^(?:\d{4}-\d{2}-\d{2}|[A-Za-z]+ \d{1,2}, \d{4})$/.test(clean)) return
  const date = new Date(clean.includes(',') ? clean + ' UTC' : clean + 'T00:00:00Z')
  if (isNaN(date.getTime())) return
  const iso = date.toISOString().slice(0, 10)
  // Date.parse can normalize invalid days into the following month.
  if (clean !== iso && date.toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'UTC' }) !== clean)
    return
  return iso
}

function assemble(availability: Node, schedule: Node, retired: Node): OfficialCatalog {
  const records = new Map<string, RecordEntry>()
  const refs: Evidence = { tables: new Map(), availability: new Map(), retirement: new Map() }
  const known = new Map(definitions.map((m) => [m.id.toLowerCase(), m]))
  function entry(id: string, provider: string) {
    if (!id || id.length > 160 || !/^[-a-zA-Z0-9.+_ ()]+$/.test(id)) invalid()
    // The availability and retirement tables can use different separators.
    // Keep the spelling of the published ID and join only recognized names.
    const versioned = versionedModel(id)
    const key = versioned ? modelKey(id) : id.toLowerCase(),
      old = records.get(key)
    if (old) return old
    const info = known.get(id.toLowerCase()) ?? versioned
    const record: RecordEntry = {
      model: {
        id,
        provider: provider || (info?.kind === 'decision' ? 'Microsoft' : '提供元未確認'),
        purpose: info?.kind === 'decision' ? '意思決定・分類' : info?.purpose || '用途未確認',
        // These region tables make no claim about which APIs a deployment exposes.
        regions: [],
        documented: true,
      },
      offerings: new Map(),
      listed: new Set(),
      dates: new Map(),
    }
    records.set(key, record)
    return record
  }

  // Keep completed retirements even when the model is no longer listed for sale.
  // The separate fine-tuning schedule does not govern base model inference.
  for (const [index, html] of [schedule, retired].entries()) {
    let azureOpenAI = false,
      hasDate = false
    for (const { number, heading, subheading, header, rows, subsection } of tables(html)) {
      if (!header || header[0] !== 'Model' || subsection === 'fine-tuned-models') continue
      const versionCol = header.indexOf('Version'),
        dateCol = header.indexOf('Retirement date')
      const publisher = index === 0 ? subheading : heading
      if (!publisher || dateCol === -1 || !rows.length) invalid()
      if (publisher === 'Azure OpenAI') azureOpenAI = true
      for (const [i, row] of rows.entries()) {
        if (row.length !== header.length) invalid()
        const version = row[versionCol] || '—',
          date = dateOf(row[dateCol])
        for (const name of row[0].split('\n')) {
          const item = entry(name.trim(), publisher === 'Azure OpenAI' ? 'OpenAI' : publisher)
          item.listed.add(version)
          if (!date) continue
          hasDate = true
          const dates = item.dates.get(version) ?? new Set<string>()
          // Do not pick one of two contradictory retirement dates for the
          // same version merely because it appeared last in a table.
          if (dates.size && !dates.has(date)) invalid()
          dates.add(date)
          item.dates.set(version, dates)
          refs.retirement.set(JSON.stringify([item.model.id, version]), [
            (index ? 'C' : 'B') + number + '.' + (i + 1),
            row[dateCol],
            name.trim(),
            row[versionCol] || '',
          ])
        }
      }
    }
    if (!azureOpenAI || !hasDate) invalid()
  }

  // Learn repeats the same provider heading under multiple deployment types.
  // A tab describes a region group, not a separate deployment type. Flex has
  // its own subheading within Global Standard and is a distinct offering.
  const confirmedGlobal = new Set<string>()
  let hasGlobal = false
  for (const { number, section, heading, subsection, subheading, header, rows } of tables(
    availability,
    true,
  )) {
    const provider = subsection.replace(/-\d+$/, '')
    const flex = provider.startsWith('flex-processing-')
    if (!globalSections.has(provider) && !flex && header?.[0] !== 'Model') continue
    const type = flex ? subheading : heading
    if (
      !type ||
      type.length > 120 ||
      !header ||
      header[0] !== 'Model' ||
      header[1] !== 'Version' ||
      header.length < 3 ||
      !rows.length
    )
      invalid()
    if (section === 'global-standard') hasGlobal = true
    const global = section === 'global-standard' && globalSections.has(provider)
    refs.tables.set('A' + number, { heading: type, section, subsection, columns: header })
    const regions = header.slice(2)
    if (regions.some((region) => !/^[a-z][a-z0-9]+$/.test(region))) invalid()
    for (const [rowIndex, [id, version, ...cells]] of rows.entries()) {
      if (!version || cells.length !== regions.length || cells.some((c) => !['', '-', '✅'].includes(c)))
        invalid()
      const item = entry(id, provider === openAISection ? 'OpenAI' : '')
      const key = JSON.stringify([type, version])
      cells.forEach((value, i) => {
        if (value !== '✅') return
        if (global) {
          confirmedGlobal.add(provider)
          item.model.globalStandard = true
        }
        const offering = item.offerings.get(key) ?? { type, version, regions: new Set<string>() }
        offering.regions.add(regions[i])
        item.offerings.set(key, offering)
        const proof = refs.availability.get(item.model.id) ?? new Map<string, AvailabilityRef>()
        proof.set(offeringKey(type, version, regions[i]), [
          'A' + number + '.' + (rowIndex + 1),
          id,
          version,
          regions[i],
          value,
        ])
        refs.availability.set(item.model.id, proof)
      })
    }
  }
  if (!refs.availability.size || (hasGlobal && confirmedGlobal.size !== globalSections.size)) invalid()

  const models = Array.from(records.values(), ({ model, offerings, listed, dates }) => {
    const versions = new Set<string>()
    if (offerings.size) {
      model.offerings = Array.from(offerings.values(), ({ type, version, regions }) => {
        versions.add(version)
        return { type, version, regions: [...regions].sort() }
      })
      model.regions = [...new Set(model.offerings.flatMap((o) => o.regions))].sort()
    }
    if (dates.size) {
      model.retirements = Array.from(dates, ([version, dates]) =>
        Array.from(dates, (date) => ({ version, date })),
      )
        .flat()
        .sort((a, b) => a.date.localeCompare(b.date) || a.version.localeCompare(b.version))
    }
    // An older retirement cannot retire a different version. Only provide a
    // model-level date when all relevant versions unambiguously agree.
    const applicable = versions.size ? [...versions] : [...listed]
    if (applicable.length === 1 && applicable[0] !== '—') model.version = applicable[0]
    if (applicable.length && applicable.every((version) => dates.get(version)?.size === 1)) {
      const values = new Set(applicable.flatMap((version) => [...dates.get(version)!]))
      if (values.size === 1) model.retirement = [...values][0]
    }
    return model
  }).sort((a, b) => a.id.localeCompare(b.id, 'en'))
  const data = {
    asOf: new Date().toISOString().slice(0, 10),
    region: 'global',
    models,
    source: sources.join('\n'),
  }
  evidence.set(data, refs)
  return data
}

export async function fetchOfficialCatalog(signal: AbortSignal): Promise<OfficialCatalog> {
  signal.throwIfAborted()
  let models: OfficialCatalog | undefined
  // Keep the tab-aware parser but share the public reader's origin lock,
  // DNS checks, robots rules and delays. Never send workload data to Learn.
  try {
    const services = await withSite(target(sources[0]), signal, async (reader, timeout) => {
      const pages = []
      for (const url of sources) {
        const page = parse((await reader.get(target(url))).text)
        pageInfo(page)
        pages.push(page)
      }
      timeout.throwIfAborted()
      models = assemble(pages[0], pages[1], pages[2])
      return readAzureServices(reader)
    })
    // Keep the object identity that holds this fetch's row-level evidence.
    if (!models) invalid()
    return Object.assign(models, services)
  } catch (error) {
    signal.throwIfAborted()
    // A failure of the independent service listing, including a site timeout,
    // cannot invalidate complete model tables or advance the service date.
    if (models) {
      models.servicesWarning =
        'Foundry Tools の公式一覧を確認できなかったため、サービスの更新を見送りました。'
      return models
    }
    if (error instanceof ReadIssue)
      throw new ReadIssue('Microsoft Learn の更新を見送りました。' + error.message)
    invalid()
  }
}
