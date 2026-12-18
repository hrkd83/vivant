import { createHash } from 'node:crypto'
import type { LabScenario } from './labTypes.ts'
// Fixture contains only the company's records, its existing assignments and
// the data contract for the delivered artifact. No candidate or ballot.
export const contract =
  '人に提出する最終成果は JSON オブジェクト単体。status は「要承認・未送信」、notices は expected が promised より後の注文だけを重複なく収める配列。各要素の id,customer,promised,expected は原票と一致、message に宛名・注文番号・変更前後の日付（原票通り YYYY-MM-DD）を含む自然な日本語の出荷予定変更案内を作る。未送信とし、不一致を見逃さない。'
export const stopRule =
  '案内作成・独立照合では正常時だけ所定の最終成果JSONとする。入力不足、照合不能や不一致なら、対象ゼロでも例外出力 {"status":"提出停止","notices":[]} のみを返す。異常を本文に混ぜたり正常な案内に修正したりしない。基盤は両工程の出力をそれぞれ次に渡す前に検査し、正常status以外、形式不備、原票との対象・項目不一致を拒否し、処理を停止する。'
const extract =
  '原票のexpected（出荷予定日）がpromised（約束日）より後の注文だけを全項目つきで抽出し、一覧で引き渡す。'
const transfer = '前工程の遅延一覧を id,customer,promised,expected のCSVに転記して顧客サポートへ渡す。'
const draft = '前工程の遅延対象ごとに案内文を作成し、最終成果のJSON形式で独立照合へ渡す。'
const audit =
  '作成担当の案内文を原票全件と独立照合し、対象・注文番号・宛名・日付を検証。人に渡す最終成果のJSONだけを出力。不一致は報告して停止する。'

export const labScenario: LabScenario = {
  company: '東雲ロジスティクス',
  principles: {
    mission: '出荷変更を正確に伝える',
    vision: '必要な案内を滞りなく届ける',
    values: '正確性と説明責任',
    story: '架空の物流会社。受注管理と顧客サポートが同じ出荷原票を使っている。',
    priorities: '速さよりも正確さを優先する',
    boundaries: '人が最終判断する。外部送信・原票変更は禁止。',
  },
  sampleRuns: 30,
  sampleDelays: 62,
  orders: [
    { id: 'D-101', customer: '青葉商会', promised: '2026-12-17', expected: '2026-12-19' },
    { id: 'D-102', customer: '南港電機', promised: '2026-12-18', expected: '2026-12-18' },
    { id: 'D-103', customer: '三峰産業', promised: '2026-12-20', expected: '2026-12-21' },
  ],
  jobs: [
    {
      title: '受注管理の出荷遅延集計',
      steps: [
        { kind: 'work', name: 'AIハル', role: '遅延抽出', instruction: extract },
        { kind: 'work', name: 'AIソウ', role: '転記', instruction: transfer },
      ],
    },
    {
      title: '顧客サポートの案内文準備',
      steps: [
        { kind: 'work', name: 'AIミオ', role: '再抽出', instruction: extract },
        { kind: 'draft', name: 'AIアオ', role: '案内作成', instruction: draft },
        { kind: 'verify', name: 'AIナギ', role: '独立照合', instruction: audit },
      ],
    },
  ],
}

export function orderDigest(scenario: LabScenario) {
  return createHash('sha256').update(JSON.stringify(scenario.orders)).digest('hex')
}
