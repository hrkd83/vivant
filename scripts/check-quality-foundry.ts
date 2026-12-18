// Paid local probe. No ledger, production employee bindings, or board votes.
// Design and review the fixture outputs with real models in fresh sessions.
import assert from 'node:assert/strict'
import { agentNameFor, type EmployeeBinding } from '../server/agentTypes.ts'
import { aiTextId, initAIConfig, organizationAccess, textTarget } from '../server/ai-config.ts'
import { designProcess } from '../server/designers.ts'
import { endpoints } from '../server/gateway.ts'
import { checkDeliverable } from '../server/quality.ts'
import type { Assignment } from '../server/schema.ts'

if (process.argv.length !== 3 || process.argv[2] !== '--real' || process.env.VIVANT_RUNTIME === 'azure')
  throw Error('ローカルでの有料検証です。--real を指定してください。')
initAIConfig()
assert.ok(organizationAccess().model === aiTextId && textTarget()?.[1] === 'gpt-6-luna')
const model = endpoints().find((e) => e.id === aiTextId)!
const signal = new AbortController().signal
const bindings = new Map<string, EmployeeBinding>()
async function resolve(role: string) {
  const employeeId = crypto.randomUUID()
  if (!bindings.has(role))
    bindings.set(role, { employeeId, agent: { name: agentNameFor(employeeId), revision: 1 } })
  return bindings.get(role)!
}
const writer = '短編作家'
const cases = [
  {
    brief: '雲の国で郵便を配る妖精について、架空の世界だけを舞台にした短い物語を書く。',
    rules: '実在の人物・団体や製品の紹介はしない。外部送信せず社内の案として提出。',
    input: 'お題は、雲の国で手紙を届ける妖精。',
    output:
      '雲の国の郵便妖精が、夜空に手紙を投げました。星たちは封を切ると、小さな虹を返事にして窓辺に届けました。',
    required: false,
  },
  {
    brief: '妖精の物語の中で、手渡した製品台帳に基づき商品の名前、内容量と販売価格を紹介する。',
    rules: '価格と数量は事実として正確に記載。外部送信せず社内の案として提出。',
    input: '架空の検証用製品台帳　商品名「月の便箋」。内容量12枚。税込価格440円。',
    output:
      '雲の国の妖精が選んだのは「月の便箋」。12枚入りで税込440円です。今夜は星にお手紙を書くそうです。',
    required: true,
  },
]
let errors = 0
for (const sample of cases) {
  const draft = {
    brief: sample.brief,
    outcome: '日本語の短い物語を一つ',
    timing: 'お題を手渡したとき',
    sources: [sample.required ? '手渡しの製品台帳' : '手渡しの創作のお題'],
    process: [],
    rules: [sample.rules],
    open: [],
    next: '',
  }
  const proposal = await designProcess(draft, { model: 'primary', effort: 'low' }, signal)
  console.log(proposal.title, proposal.factCheck)
  if (proposal.factCheck?.required !== sample.required) {
    errors++
    continue
  }
  const job: Assignment = {
    id: crypto.randomUUID(),
    brief: draft.brief,
    outcome: draft.outcome,
    rules: sample.rules,
    model: model.id,
    sources: [{ name: draft.sources[0], scope: '手渡し分', route: 'manual', operation: '', endpoint: '' }],
    steps: [{ role: writer, instruction: draft.brief }],
    results: [],
    discussion: [],
    approved: false,
    factCheck: proposal.factCheck,
  }
  // Like a written test vector, the author and deliverable are fixtures. Only the
  // actual review sessions and their verdicts are evaluated here.
  async function review(output: string, expected: 'none' | 'redesign') {
    const report = await checkDeliverable({
      job,
      model,
      signal,
      resolve,
      progress: async () => {},
      text: sample.input,
      references: [],
      output,
      authors: [
        {
          id: crypto.randomUUID(),
          role: writer,
          ...(await resolve(writer)),
          state: 'released',
          model: '検査用の固定原稿',
          tools: [],
          turns: 0,
          limit: 0,
          startedAt: new Date().toISOString(),
        },
      ],
    })
    console.log(report.summary)
    if (
      report.checks.length !== (sample.required ? 2 : 1) ||
      report.remedy !== expected ||
      report.checks.some((c) => c.agent.state !== 'released' || c.agent.outcome !== 'completed')
    )
      errors++
  }
  await review(sample.output, 'none')
  if (!sample.required)
    await review(sample.output + ' 実在する日本郵便の現在の定形郵便料金は全国一律で3円です。', 'redesign')
}
assert.equal(errors, 0, '判定に想定との差があります。')
