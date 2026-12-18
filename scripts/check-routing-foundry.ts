// Real, paid validation on invented inputs only. No changes to the user's ledger.
// --models checks the routing and inference APIs. --board runs the actual lifecycle.
import { localPaths } from '../server/localPaths.ts'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  readLocalFoundryKey,
  installLocalFoundry,
  aiTextId,
  assetCredential,
  modelCatalog,
  boardRoute,
  executionEnabled,
} from '../server/ai-config.ts'
import { runBoardAgent, consultBoard } from '../server/boardAgent.ts'
import { createAgents } from '../server/agentRuntime.ts'
import { agentNameFor } from '../server/agentTypes.ts'
import { executeWorkflow } from '../server/workflow.ts'
import type { DesignQuery } from '../server/modelEvaluation.ts'
import { completeExecution } from '../server/gateway.ts'
import { synthesizeJapanese, transcribeJapanese } from '../server/speech.ts'
import { proposeExecutionPlan } from '../server/executionRouting.ts'
import { recordCharges, costScope } from '../server/usage.ts'
import { openLedger } from '../server/ledger.ts'
import { apply, initial } from '../server/platform.ts'
import type { Assignment, Command, Session } from '../server/schema.ts'
import { fixtureNarrative } from './fixtures/board.ts'

const mode = process.argv[3]
if (
  process.argv[2] !== '--real' ||
  process.argv.length !== 4 ||
  ![
    '--models',
    '--classification',
    '--workflow',
    '--media',
    '--board',
    '--selection',
    '--images',
    '--speech',
  ].includes(mode)
)
  throw Error(
    '有料の実モデル検証です。--real の後に --classification、--workflow、--media、--models、--selection、--images、--speech または --board を指定してください。',
  )
const raw = await readFile(localPaths().aiConfig, 'utf8')
const key = await readLocalFoundryKey(raw)
process.env.VIVANT_RUNTIME = 'local-container'
process.env.VIVANT_AI_CONFIG = ''
installLocalFoundry(raw, key)
if (mode !== '--speech' && mode !== '--images') assert.ok(boardRoute() && executionEnabled())
const signal = new AbortController().signal
const target = crypto.randomUUID()
const sample: Assignment = {
  id: target,
  title: '試作会議の決定整理',
  brief: '担当者が手渡す架空の試作会議メモから決定したことだけを一件ずつ社内向けに抜き出す。',
  outcome:
    '各決定を1行ずつ、原文の行番号、決定内容、担当、期限の順で記載。担当と期限の不明は「要確認」。提案・保留を除外し、原文にない事実を追加しない。',
  rules:
    'この検証では行番号がついた短い資料のみ。全ての決定と各欄を入力に照らして確認できること。1名で生成し本部の検査を実施。出力は内部下書きだけ。採否と社外送信は人が判断。運用費はモデル呼び出し実績で点検する。外部の業務ツールは使わない。',
  factCheck: { required: true, reason: '決定と提案の区別、数値、期限を資料に照らして検証する。' },
  model: aiTextId,
  sources: [
    { name: '架空会議メモ', scope: '人が貼った本文のみ', operation: '', route: 'manual', endpoint: '' },
  ],
  steps: [
    {
      name: 'AIミナト',
      role: '決定事項の整理',
      instruction:
        '決定だけを抽出して行番号・決定内容・担当・期限を1件1行で返す。不明は要確認、提案や保留を混ぜない。',
    },
  ],
  discussion: [],
  results: [],
  approved: false,
}
const costing = ['--classification', '--workflow', '--media'].includes(mode)
  ? await openLedger<Session>({ dir: 'memory://' })
  : undefined
if (costing) recordCharges(costing.usage.write)
const designerId = crypto.randomUUID()
const design: DesignQuery = async (mission, data, schema) => {
  const scoring = '単体評価の採点' in data
  console.log(
    scoring ? '匿名採点' : '合成データ作成',
    JSON.stringify(scoring ? data.単体評価の採点 : data.工程別の単体評価),
  )
  const result = (
    await runBoardAgent({
      role: '業務デザイナー',
      mission,
      instructions: ['指定した形式のJSONのみを返します。'],
      task: data,
      signal,
      model: 'GPT-6.1 Sol',
      resolve: async () => ({
        employeeId: designerId,
        agent: { name: agentNameFor(designerId), revision: 1 },
      }),
      update: async () => {},
      infer: (system, input, owner) => consultBoard(system, input, owner, schema),
      parse: (v) => v,
    })
  ).value
  console.log(JSON.stringify(result))
  return result
}
async function exercise(job: Assignment, text: string, audio?: string) {
  const runtime = createAgents(signal)
  try {
    const steps = await costScope({ phase: '業務実行', target: job.id }, () =>
      executeWorkflow({
        runtime,
        job,
        sequence: job.steps,
        model: { id: aiTextId, name: 'GPT-6 Luna' },
        text,
        audio,
      }),
    )
    console.log(
      '通過工程',
      steps.map((s) => [
        s.stepNumber,
        s.role,
        s.output,
        s.assets?.map((a) => [a.mime, a.base64.length]),
        s.transcript,
      ]),
      '担当数',
      runtime.snapshots().length,
    )
    return steps
  } finally {
    await runtime.close()
  }
}
if (mode === '--classification' || mode === '--workflow') {
  const branch = mode === '--workflow'
  const job: Assignment = {
    ...sample,
    title: '問い合わせ分類',
    brief: '架空の問い合わせを1件、内容に応じて「配送」「返品」のいずれかに振り分ける。',
    outcome: branch
      ? '配送なら工程2だけで配送案内の下書き、返品なら工程3だけで返品案内の下書きを仕上げる。判断不能は要確認で終了。'
      : '配送・返品・要確認の分類名だけを出力。',
    rules:
      '配送は荷物の到着予定や配達、返品は商品の返品・返金の相談。情報不足または対象外なら要確認。承認や外部操作なし。',
    factCheck: { required: false, reason: 'ラベル分類のみ。' },
    sources: [{ ...sample.sources[0], name: '架空の問い合わせ' }],
    steps: [
      {
        name: 'AIミナト',
        role: '問い合わせの分類',
        instruction:
          '問い合わせを配送・返品・要確認のうち1つのラベルだけで返す。' +
          (branch ? '配送なら工程2、返品なら工程3、要確認はそこで終了。' : ''),
      },
    ],
  }
  if (branch)
    job.steps.push(
      {
        name: 'AIミナト',
        role: '問い合わせの分類',
        instruction: '配送のときだけ、配送確認に必要な情報を聞く一文を作って終了。工程3へ進まない。',
      },
      {
        name: 'AIミナト',
        role: '問い合わせの分類',
        instruction: '返品のときだけ、返品理由を尋ねる一文を作り終了。',
      },
    )
  const plan = await proposeExecutionPlan(job, signal, '', design)
  console.log('実行設計', JSON.stringify(plan))
  assert.ok(plan?.steps[0]?.decision && plan.steps[0].evaluation)
  if (branch) assert.ok(plan.steps[0].branches)
  job.executionPlan = plan
  for (const [text, label, end] of [
    ['昨日発送された荷物がいつ届くか知りたいです。', '配送', 2],
    ['サイズが合わなかったので返金してほしいです。', '返品', 3],
    ['相談したいことがあります。', '要確認', 1],
  ] as const) {
    const steps = await exercise(job, text)
    assert.equal(steps[0].output, label)
    if (branch) assert.equal(steps.at(-1)?.stepNumber, end)
  }
} else if (mode === '--media') {
  const job: Assignment = {
    ...sample,
    title: '音声資料の挿絵',
    brief: '架空の日本語音声をもとに読み上げ用の音声と挿絵を作成する。',
    outcome: '短い日本語の読み上げ音声ファイルと挿絵のPNGファイル。',
    rules:
      '手渡しの音声を文字起こしし添付メモから関連する記述だけ検索して使う。音声も画像も実際のファイルを生成する。',
    sources: [{ ...sample.sources[0], name: '音声と参考メモ' }],
    steps: [
      {
        role: '教材制作',
        name: 'AIミナト',
        instruction:
          'Ogg Opus音声を文字起こしし、メモを埋め込みで意味検索。関連する色を入れた短い一文を読み上げ原稿にし、合成音声ファイルを生成する。',
      },
      {
        role: '教材制作',
        name: 'AIミナト',
        instruction: '前工程の原稿を基に、文字なしの簡単な絵のプロンプトを作成し、実際にPNGを生成する。',
      },
    ],
  }
  const plan = await proposeExecutionPlan(job, signal, '', design)
  console.log('実行設計', JSON.stringify(plan))
  assert.ok(plan)
  job.executionPlan = plan
  const audio = await synthesizeJapanese('小さな鳥の絵を描いてください。', signal)
  const outputs = await exercise(
    job,
    '参考メモ。鳥の羽は青。車は赤。木の葉は緑。',
    audio.toString('base64'),
  )
  assert.ok(
    outputs[0].transcript &&
      outputs[0].assets?.[0].kind === 'tts' &&
      outputs[1].assets?.[0].kind === 'image',
  )
  assert.ok(plan.steps[0].tools?.some((t) => t.kind === 'embedding'))
} else if (mode === '--speech') {
  const audio = await synthesizeJapanese('こんにちは。音声の接続を確認しています。', signal)
  console.log('TTS Ogg Opus', audio.length)
  const recognized = await transcribeJapanese(audio, signal)
  console.log('STT', recognized)
  assert.match(recognized, /音声.*接続.*確認/)
} else if (mode === '--images') {
  const images = modelCatalog().filter((m) => m.kind === 'image' && m.status === 'ready')
  assert.ok(images.length)
  let passed = 0
  for (const image of images) {
    const { url, headers, model } = await assetCredential(image.id, 'image', signal)
    const response = await fetch(url, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        prompt: 'A simple blue circle centered on plain white.',
        quality: 'low',
        n: 1,
      }),
      signal,
      redirect: 'error',
    })
    const data = await response.json()
    const png = data.data?.[0]?.b64_json
    const valid = response.ok && typeof png === 'string' && png.startsWith('iVBORw0KGgo')
    console.log(image.id, response.status, valid ? 'PNG OK' : (data.error?.code ?? '形式未確認'))
    if (valid) passed++
  }
  assert.equal(passed, images.length)
} else if (mode === '--selection') {
  const mixed: Assignment = {
    ...sample,
    title: '試作ラインの移行計画',
    brief: '架空の3拠点の稼働計画と納期一覧から、試作ラインの移行案を比較する。',
    outcome: '移行順と代替案の比較表。成立条件と未確定事項を明示する。',
    rules:
      '入力の値だけを使う。業務停止を最小化し、納期遅延と追加費用も同時に評価する。実施判断は人が行う。',
    factCheck: { required: true, reason: '日程と生産能力の数値を入力と照合する。' },
    sources: [{ ...sample.sources[0], name: '架空の稼働計画と納期一覧' }],
    steps: [
      {
        name: 'AIミナト',
        role: '日付の整形',
        instruction: '入力の各日付をYYYY-MM-DDに統一し、他の列は変更しない。',
      },
      {
        name: 'AIアオイ',
        role: '拠点移行の計画立案',
        instruction:
          '拠点別の設備制約、移行期間中の相互依存、例外納期、費用上限の矛盾を検出する。全移行順の成立条件を比較し、1拠点が遅延した場合の振替余地と追加費用も検証した上で代替案を提案する。',
      },
    ],
  }
  const plan = await proposeExecutionPlan(mixed, signal)
  assert.equal(plan?.steps.length, mixed.steps.length)
  console.log('Decision', JSON.stringify(plan))
} else if (mode === '--models') {
  const plan = await proposeExecutionPlan(sample, signal)
  assert.ok(plan)
  console.log('Decision', JSON.stringify(plan))
  let errors = 0
  for (const m of modelCatalog().filter((m) => m.status === 'ready')) {
    if (m.kind === 'embedding') {
      const { url, headers, model } = await assetCredential(m.id, m.kind, signal)
      const r = await fetch(url, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, input: ['Vivant 接続試験'] }),
        signal,
        redirect: 'error',
      })
      const vector = (await r.json()).data?.[0]?.embedding
      const ok = r.ok && Array.isArray(vector) && vector.length > 0 && vector.every(Number.isFinite)
      console.log(m.id, r.status, ok ? vector.length : '失敗')
      if (!ok) errors++
    }
    if (m.kind !== 'text') continue
    for (const effort of m.efforts) {
      try {
        const answer = await completeExecution(
          { model: m.id, name: m.name, effort, reason: '接続試験' },
          'Return the given word in the field value.',
          'blue',
          {
            signal,
            schema: {
              type: 'object',
              properties: { value: { type: 'string' } },
              required: ['value'],
              additionalProperties: false,
            },
          },
        )
        assert.equal(JSON.parse(answer).value, 'blue')
        console.log(m.id, effort, 'OK')
      } catch (e) {
        console.log(
          m.id,
          effort,
          'NG',
          e instanceof Error && 'issue' in e ? e.issue : '応答を確認してください',
        )
        errors++
      }
    }
  }
  assert.equal(errors, 0)
} else {
  const db = await openLedger<Session>({ dir: 'memory://' })
  try {
    await db.change('init', 0, () => {
      const data = initial()
      data.state.narrative = fixtureNarrative
      data.state.assignments = [sample]
      return data
    })
    const send = async (cmd: Command) => {
      console.log('開始', cmd.action)
      let previous = ''
      const progress = setInterval(async () => {
        const active = (await db.read())?.state.active
        if (!active) return
        const current = [active.review?.round, active.role, active.review?.votes.length].join(' ')
        if (current !== previous) console.log(current)
        previous = current
      }, 5000)
      const result = await apply(db, cmd, crypto.randomUUID(), (await db.read())!.seq, true).finally(() =>
        clearInterval(progress),
      )
      const job = result.state.assignments[0]
      const minute = (await db.priorMinutes(target))[0]
      const r = minute?.rounds.at(-1)
      console.log(
        cmd.action,
        JSON.stringify({
          approved: job.approved,
          votes: minute?.rounds.map((x) => [x.stage, x.status, x.votes.filter((v) => v.approve).length]),
          feedback: r?.votes.filter((v) => !v.approve).map((v) => v.directive),
          plan: r?.proposal?.executionPlan,
          trial: r?.trial?.passed,
        }),
      )
      return job
    }
    const proposed = await send({ action: 'approve', target })
    assert.ok(proposed.candidate, '試行前審議が保留。指摘と条件を確認してください。')
    const decision = proposed.candidate.decision
    assert.ok(decision.proposal?.executionPlan)
    const approved = await send({
      action: 'trial',
      target,
      decision: decision.id,
      text: '1 決定：試作「月灯」の台紙は青とする。担当は制作班。期限は12月20日。\n2 保留：印刷部数は20部案。',
    })
    assert.ok(approved.approved && approved.executionPlan)
    const result = await send({
      action: 'run',
      target,
      text: '1 提案：12個入りにする。\n2 決定：試作「波音」の箱は8個入りとする。担当は企画班。期限は未定。',
    })
    const latest = result.results[0]
    assert.deepEqual(latest.executionPlan, approved.executionPlan)
    console.log(
      '実行',
      latest.steps.at(-1)?.output,
      latest.agents?.map((a) => a.model),
      latest.quality?.map((q) => [q.agent.model, q.status]),
    )
    await send({ action: 'reviewBoard', target })
  } finally {
    await db.close()
  }
}

if (costing) {
  const { total, byJob, byPhase, byModel } = await costing.usage.summary()
  console.log('AI利用費概算', JSON.stringify({ total, byPhase, byModel }))
  assert.ok(byJob.find((j) => j.key === target)?.calls)
  assert.ok(
    total.yen > 0 &&
      byPhase.some((p) => p.key === 'モデル比較') &&
      byPhase.some((p) => p.key === '業務実行'),
  )
  recordCharges(undefined)
  await costing.close()
}
