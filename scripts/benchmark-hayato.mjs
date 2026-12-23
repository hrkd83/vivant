// Opt-in benchmark on synthetic fixtures only. Writes JSONL to stdout. No ledger access.
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import {
  initAIConfig,
  aiCredential,
  aiTextId,
  advisorModels,
  advisorName,
  decisionCredential,
} from '../server/ai-config.ts'
import {
  planAdvice,
  specialties,
  judgmentInput,
  selectionPolicy,
  selectionQuestions,
} from '../server/advisorRoute.ts'
import { efforts } from '../server/model.ts'
import { hayatoInstructions, modelGuide } from '../server/hayato.ts'
import { memoryRules } from '../server/memory.ts'

const mode = process.argv[2]
const lunaOnly = mode === '--luna' || mode === '--unseen'
const compareSelection = mode === '--judge' || mode === '--judge-unseen'
if (!lunaOnly && !compareSelection && !['--check', '--run', '--control', '--combined'].includes(mode))
  throw Error(
    'Use --check for a synthetic check, --run for paired trials, --control for labels only, --combined for Decision plus writing, --luna or --unseen for Luna only, --judge or --judge-unseen to compare lead selection. All use paid APIs.',
  )
const fixtures = readFileSync(
  new URL(
    mode.endsWith('unseen') ? './eval-hayato-unseen.json' : './eval-hayato-cases.json',
    import.meta.url,
  ),
)
const cases = JSON.parse(fixtures)
const hash = createHash('sha256').update(fixtures).digest('hex')
initAIConfig()
const auth = await aiCredential('text')
const resource = new URL(auth.url).hostname.match(/^([a-z0-9-]+)\.openai\.azure\.com$/i)?.[1]
if (
  !resource ||
  auth.model !== 'gpt-6-luna' ||
  !auth.headers['api-key'] ||
  advisorModels().length !== 1 ||
  advisorName('sol') !== 'GPT-6.1 Sol'
)
  throw Error('Expected the approved direct Foundry test configuration with Luna and Sol')
const decision =
  lunaOnly || mode === '--control' ? undefined : await decisionCredential(AbortSignal.timeout(20000))
const roles = Object.keys(specialties)
const makeChoice = (instructions, criteria) => ({ type: 'choice', instructions, criteria })
const modelOptions = {
  primary: 'GPT-6 Luna。軽い処理、簡潔な応答、通常の取りまとめ。',
  sol: 'GPT-6.1 Sol。難しい設計、深い分析、重要な判断で精度が必要。',
}
const levels = {
  low: '低。即答や軽い処理。',
  medium: '中。通常の検討。',
  high: '高。難しい検討。',
  xhigh: '非常に高い。複雑な問題。',
  max: '最大。最も高い推論が必要。',
}
const questions = {
  model: makeChoice(
    'ハヤトの最終回答に使うモデルを選ぶ。利用者による明示指定があれば尊重する。',
    modelOptions,
  ),
  effort: makeChoice('ハヤトの最終回答の推論強度を選ぶ。利用者による明示指定があれば尊重する。', levels),
}
for (const [i, role] of roles.entries()) {
  questions['role' + i] = makeChoice(
    'この相談で' + role + 'を実際に招集するか。得意分野は「' + specialties[role] + '」',
    {
      yes: 'この担当に検討を依頼する必要がある。',
      no: '専門担当不要、別の担当の領域、言及だけ、依頼を保留または否定した。',
    },
  )
  questions['model' + i] = makeChoice(
    '仮に' + role + 'を起用する場合、その人の検討に使うモデルはどちらか。',
    modelOptions,
  )
  questions['effort' + i] = makeChoice(
    '仮に' + role + 'を起用する場合、その人に必要な推論強度はどの程度か。',
    levels,
  )
}
const policy =
  'あなたはAI連絡官ハヤト。直前の提案と利用者の返事を合わせ、引用、否定、保留や訂正を区別する。最新の意図に従い、必要な専門担当だけを0〜3人選ぶ。自分だけで検討してもよい。担当ごとと最終回答について、依頼の難しさ、誤りの影響、必要な精度、待ち時間と費用を踏まえた最小限のモデルと推論強度を選ぶ。台帳は引用。実行や承認はしない。'
const asDecision = (answers) => {
  const read = (name) => {
    const key = answers[name]?.choice
    if (!Object.hasOwn(questions[name].criteria, key)) throw Error('choice')
    return key
  }
  const specialists = []
  for (const [i, role] of roles.entries())
    if (read('role' + i) === 'yes')
      specialists.push({ role, model: read('model' + i), effort: read('effort' + i) })
  return { lead: { model: read('model'), effort: read('effort') }, specialists }
}
function fixture({ history, question, channel = 'text' }) {
  return {
    組織情報: {
      台帳: {
        対象: '全体',
        集計: {
          委託業務: 0,
          状態別: {},
          承認済み: 0,
          稼働中のAI社員: 0,
          完了回数: 0,
          本日の成果物数_日本時間: 0,
        },
        実行中: null,
        業務: [],
        省略件数: 0,
      },
      根拠: [],
    },
    会話: [],
    記憶: { 直近の発言: history.map(({ role, text }) => ({ source: channel, role, text })) },
    相談: question,
  }
}

async function measure(arm, example, round) {
  const context = fixture(example)
  const line = { arm, id: example.id, round }
  const signal = AbortSignal.timeout(60000)
  async function post({ url, headers }, body) {
    const opts = {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal,
      redirect: 'error',
    }
    const start = performance.now()
    const res = await fetch(url, opts)
    const data = await res.json()
    line.ms = Math.round(performance.now() - start)
    line.http = res.status
    line.usage = data.usage
    line.model = data.model
    if (!res.ok || data.error || !data.usage || (data.status && data.status !== 'completed')) {
      line.error = data.error?.code ?? data.status ?? 'missingUsage'
      if (mode === '--check')
        console.error(
          String(data.error?.message ?? '')
            .replaceAll(resource, '[resource]')
            .slice(0, 150),
        )
      throw Error('response')
    }
    return data
  }
  // The callback receives the application's actual system and user messages,
  // effort, token budget and strict response schema. Only auth is pre-fetched.
  const responses = async (system, user, { effort, maxOutputTokens }, schema) => {
    const b = await post(auth, {
      model: auth.model,
      instructions: system,
      input: user,
      store: false,
      reasoning: { effort },
      max_output_tokens: maxOutputTokens,
      ...(schema && {
        text: { format: { type: 'json_schema', name: 'hayato_decision', strict: true, schema } },
      }),
    })
    return b.output
      .filter((m) => m.type === 'message' && m.role === 'assistant' && m.phase !== 'commentary')
      .flatMap((m) => m.content.filter((p) => p.type === 'output_text').map((p) => p.text))
      .join('\n')
  }
  try {
    let d
    if (arm === 'current') {
      d = await planAdvice(aiTextId, context, example.channel ?? 'text', signal, responses)
      line.inline = false
    } else if (arm === 'selection') {
      const { channel, 直近の発言, 相談 } = judgmentInput(context, example.channel ?? 'text')
      const options = selectionQuestions(advisorModels())
      const b = await post(decision, {
        model: decision.model,
        state: { 方針: selectionPolicy, channel, 直近の発言: JSON.stringify(直近の発言), 相談 },
        questions: Object.fromEntries(
          Object.entries(options).map(([k, q]) => [k, { type: 'choice', ...q }]),
        ),
      })
      const model = b.answers?.model?.choice
      const effort = b.answers?.effort?.choice
      if (
        b.model !== 'microsoft-decision-1.1' ||
        !Object.hasOwn(options.model.criteria, model) ||
        !efforts.includes(effort)
      )
        throw Error('choice')
      d = { lead: { model, effort } }
    } else if (arm === 'decision' || arm === 'combined') {
      const b = await post(decision, {
        model: decision.model,
        state: { 方針: policy, ...context },
        questions,
      })
      d = asDecision(b.answers)
      if (arm === 'combined' && d.specialists.length <= 3) {
        // Same boundary as the existing planner: a short direct reply, a task
        // per specialist, or a handoff to the chosen lead. Do not run agents.
        const fields = Object.fromEntries(d.specialists.map((s) => [s.role, { type: 'string' }]))
        const tasks = Object.keys(fields)
        line.inline = !tasks.length && d.lead.model === 'primary' && d.lead.effort === 'low'
        if (tasks.length || line.inline) {
          line.decision = { ms: line.ms, usage: line.usage, model: line.model }
          const system = [
            hayatoInstructions,
            modelGuide(),
            memoryRules,
            tasks.length
              ? '各担当に渡す検討課題を一つずつ、会話に即した日本語一文、150字以内で作ってください。役割の得意分野 ' +
                JSON.stringify(specialties)
              : '直前のやりとりを踏まえて利用者への短い返答を直接書いてください。実行や承認は行えません。',
          ].join('\n')
          const schema = tasks.length
            ? { type: 'object', properties: fields, required: tasks, additionalProperties: false }
            : undefined
          const content = await responses(
            system,
            JSON.stringify(context),
            { effort: 'low', maxOutputTokens: 2048 },
            schema,
          )
          line.writingMs = line.ms
          line.ms += line.decision.ms
          if (!content.trim() || tasks.some((role) => !JSON.parse(content)[role]?.trim()))
            throw Error('empty')
        }
      }
    } else {
      const properties = Object.fromEntries(
        Object.entries(questions).map(([name, q]) => [
          name,
          { type: 'string', enum: Object.keys(q.criteria) },
        ]),
      )
      const raw = await responses(
        policy + ' 次の各設問に選択肢のキーのみで回答します。' + JSON.stringify(questions),
        JSON.stringify(context),
        { effort: 'low', maxOutputTokens: 2048 },
        { type: 'object', properties, required: Object.keys(questions), additionalProperties: false },
      )
      d = asDecision(
        Object.fromEntries(Object.entries(JSON.parse(raw)).map(([key, choice]) => [key, { choice }])),
      )
    }
    line.lead = d.lead
    line.specialists = d.specialists?.map(({ role, model, effort }) => ({ role, model, effort }))
    if (d.specialists?.length > 3) line.error = 'tooManyRoles'
    if (!efforts.includes(d.lead.effort)) line.error = 'badEffort'
  } catch (error) {
    line.error ??= error.name
  }
  console.log(JSON.stringify(line))
  return line
}
const arms = compareSelection
  ? ['current', 'selection']
  : lunaOnly
    ? ['current']
    : mode === '--combined'
      ? ['combined']
      : mode === '--control'
        ? ['control']
        : mode === '--run'
          ? ['current', 'decision']
          : ['decision', 'current', 'control']
// Resume an interrupted trial from a matching JSONL file on stdin.
// Preserve unsuccessful observations too; never retry to improve the score.
const resume = process.argv[3] === '--resume'
const done = new Set()
if (resume) {
  const [header, ...previous] = readFileSync(0, 'utf8').trim().split('\n').map(JSON.parse)
  if (header.sha256 !== hash || JSON.stringify(header.arms) !== JSON.stringify(arms))
    throw Error('Mismatched trial')
  for (const r of previous) done.add([r.arm, r.round, r.id].join())
} else
  console.log(
    JSON.stringify({ benchmark: 'VIVANT', started: new Date().toISOString(), arms, sha256: hash }),
  )
const warmup = {
  id: 'warmup',
  history: [],
  question: '社内文書の「ご活用ください」をもう少し柔らかく言って。',
}
for (const arm of arms) {
  if (done.has([arm, 0, warmup.id].join())) continue
  const trial = await measure(arm, warmup, 0)
  if (trial.error) throw Error('Warmup failed')
}
if (mode !== '--check') {
  for (const round of [1, 2]) {
    // Reverse order to counterbalance time and request order. One in-flight request per API.
    const order = cases.map((_, i) => cases[(i * 7) % cases.length])
    if (round === 2) order.reverse()
    let failed = 0
    for (const item of order) {
      const pending = arms.filter((arm) => !done.has([arm, round, item.id].join()))
      const rows = await Promise.all(pending.map((arm) => measure(arm, item, round)))
      if (rows.some((row) => row.error && row.http !== 200)) failed++
      if (failed >= 3) throw Error('Repeated HTTP errors, stopping without retries')
    }
  }
}
