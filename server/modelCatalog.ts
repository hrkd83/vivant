import type { ModelConnection, ModelPlugin, ExecutionEffort } from './schema.ts'
import { modelKey } from './foundryCatalog.ts'

// The catalog describes requested families. Only an operator's explicit, same-resource
// deployment list makes a model executable. These are routing preferences, not benchmarks.
type Definition = Pick<ModelConnection, 'id' | 'name' | 'kind' | 'purpose'> &
  Pick<ModelPlugin, 'reasoningProfile'> & { label?: string }
const tiers = [
  ['luna', 'Luna', '短い定型処理・抽出・整形。応答の速さと処理量を優先', 'fast'],
  ['terra', 'Terra', '一般的な文書作成・要約・分類', 'general'],
  ['sol', 'Sol', '条件の多い推論・照合・専門的な検討', 'analytical'],
  ['astra', 'Astra', '複数の制約が競合し、深い分析や統合を要する難題', 'deep'],
] as const
export const definitions: Definition[] = [
  ...['6.3', '6.2', '6.1', '6'].flatMap((version) =>
    tiers
      .filter(([tier]) => {
        if (version === '6.3') return tier === 'astra'
        if (version === '6.2') return tier === 'astra' || tier === 'sol'
        return true
      })
      .map(([tier, title, purpose, reasoningProfile]) => ({
        id: 'gpt-' + version + '-' + tier,
        label: tier + (version === '6' ? '' : version.replace('.', '')),
        kind: 'text' as const,
        name: 'GPT-' + version + ' ' + title,
        purpose,
        reasoningProfile,
      })),
  ),
  {
    id: 'text-embedding-3-small',
    kind: 'embedding',
    name: 'text-embedding-3-small',
    purpose: '文書のベクトル化・検索用',
  },
  {
    id: 'text-embedding-3-large',
    kind: 'embedding',
    name: 'text-embedding-3-large',
    purpose: '文書のベクトル化・検索用',
  },
  { id: 'gpt-image-2.5-flare', kind: 'image', name: 'GPT-Image 2.5 Flare', purpose: '画像生成用' },
  { id: 'gpt-image-2.5-sunburst', kind: 'image', name: 'GPT-Image 2.5 Sunburst', purpose: '画像生成用' },
]
export const executionEfforts: ExecutionEffort[] = ['low', 'medium', 'high']

// A newly discovered version can use the existing transport only if its
// canonical family and version are unambiguous. Other entries (transcribe,
// preview suffixes, aliases) remain catalog information only.
export function versionedModel(id: string) {
  const parts = /^(microsoftdecision|gptlive)([0-9]+(?:\.[0-9]+)?)$/.exec(modelKey(id))
  if (!parts) return
  const version = parts[2]
  if (parts[1] === 'gptlive')
    return {
      id: 'gpt-live-' + version,
      kind: 'voice',
      name: 'GPT-Live ' + version,
      purpose: 'リアルタイム音声会話',
    } as const
  return {
    id: 'microsoft-decision-' + version,
    kind: 'decision',
    name: 'Microsoft Decision-' + version,
    purpose: '実行モデル・推論強度の選定、分類・条件分岐、日次の再評価',
  } as const
}
