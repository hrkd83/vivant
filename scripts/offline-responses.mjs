// Included in the disposable server only. Follow-up turns must receive the
// previous draft from the server, including across a change of input channel.
function simulatedHandoff({ 直近の発言, 現在の案 }) {
  const latest = 直近の発言.findLast((entry) => entry.role === 'user')
  const update = (draft) => JSON.stringify({ action: 'update', draft })
  if (latest?.text.includes('毎週金曜') && 現在の案?.timing === '毎週月曜')
    return update({
      ...現在の案,
      timing: '毎週金曜',
      rules: ['依頼者が一覧を確認する'],
      open: ['発注台帳の保管場所'],
      next: '発注台帳はどこにありますか？',
    })
  if (latest?.text.includes('毎週月曜'))
    return update({
      brief: '発注台帳の変更点を報告する',
      outcome: '変更一覧',
      timing: '毎週月曜',
      sources: ['発注台帳'],
      process: ['前回との差を照合する', '変更点を一覧にする'],
      rules: [],
      open: ['一覧の確認者'],
      next: 'どなたが一覧を確認しますか？',
    })
  if (latest?.source === 'voice' && latest.text.includes('出荷状況'))
    return update({
      brief: '出荷状況を点検する',
      outcome: '',
      timing: '毎朝',
      sources: [],
      process: [],
      rules: [],
      open: ['参照する資料'],
      next: '何を見て状況を確認しますか？',
    })
  if (latest?.source === 'text' && latest.text.includes('倉庫日報') && 現在の案?.timing === '毎朝')
    return update({
      ...現在の案,
      sources: ['倉庫日報'],
      open: ['報告形式'],
      next: 'どんな形式でまとめますか？',
    })
  return JSON.stringify({ action: 'keep', draft: null })
}

// Keep all board input and output inside this disposable fixture.
const reasons = {
  CEO: '毎週の発注変更を絞り込み、確認漏れを防げます。',
  CAIO: '照合と一覧作成は別の担当に分け、責任を明確にしています。',
  CTO: '発注台帳を手渡しで受け取り、追加の接続を使わずに実行できます。',
  CFO: '二つの工程で完結します。運用後に推論回数と確認時間を比較します。',
  CRO: '一覧は依頼者が確認し、自動で外部に送信しません。',
}

function simulatedBoard({ 担当, 審議資料 }) {
  if (担当 === '接続設計担当' && 審議資料.設計.情報源[0]?.方法 === 'manual')
    return JSON.stringify({ reason: '発注台帳は依頼者から手渡しで受け取ります。' })
  if (担当 === '分析担当' && 審議資料.隔離試行) {
    const { 入力, 試行成果 } = 審議資料.隔離試行
    if (!入力 || !試行成果) throw Error('試行の資料と成果が届いていません。')
    return JSON.stringify({ status: 'met', remedy: 'none', reason: '試行の一覧と台帳を照合しました。' })
  }
  if (担当 === '分析担当')
    return JSON.stringify({ summary: '実績はまだありません。初回に差異と原典を比較します。' })
  if (担当 === 'CEO' && !審議資料.審議)
    return JSON.stringify({ role: 'CEO', action: 'keep', principle: '', why: '実績不足' })
  if (担当 === '業務デザイナー')
    return JSON.stringify({
      instructions: ['原典と照らして差異を確認', '変更を一覧化', '原典の行番号を追記'],
    })
  if (担当 === '組織デザイナー' && 審議資料.在籍者.member_2.role === '作成') {
    return JSON.stringify({
      staff: { step_1: 'member_1', step_2: 'member_2', step_3: 'member_2' },
      additions: [],
    })
  }
  if (['launch', 'health', 'improvement'].includes(審議資料.審議) && Object.hasOwn(reasons, 担当)) {
    if (審議資料.段階 === 'post' && !審議資料.試行結果?.合格) throw Error('検査結果を確認できません。')
    const hold = 担当 === 'CRO' && 審議資料.審議 === 'health'
    return JSON.stringify({
      approve: !hold,
      reason: hold ? '原典を追えません。' : reasons[担当],
      directive: hold ? '原典の行番号を追記' : '',
      risk: hold ? '確認漏れ' : '',
    })
  }
  throw Error('想定外の審議です。')
}

const local = globalThis.fetch
globalThis.fetch = async (input, init) => {
  if (/^(file|data):/.test(input?.url ?? String(input))) return local(input, init)
  if (process.env.VIVANT_ENDPOINTS && String(input) === 'https://model.invalid/responses') {
    const { instructions, input: prompt } = JSON.parse(init.body)
    const text = instructions.includes('企業の原則の下書き')
      ? JSON.stringify(
          Object.fromEntries(
            ['mission', 'vision', 'values', 'story', 'priorities', 'boundaries'].map((field, i) => {
              const value = JSON.parse(prompt).資料[0].本文.split('\n')[i]
              return [field, { value, quote: value, source: 1 }]
            }),
          ),
        )
      : JSON.parse(prompt).審議資料
        ? simulatedBoard(JSON.parse(prompt))
        : instructions.includes('業務の引き継ぎ判定')
          ? simulatedHandoff(JSON.parse(prompt))
          : instructions.includes('会話の記録係')
            ? JSON.stringify({
                facts: ['発注台帳の変更点を報告する'],
                open: ['参照する資料'],
                next: '資料を確認する',
              })
            : instructions.includes('AIハヤト') && typeof JSON.parse(prompt).相談 === 'string'
              ? JSON.parse(prompt).相談.includes('Vivant')
                ? 'AIチームに仕事を任せられますよ。'
                : JSON.parse(prompt).相談.includes('毎週月曜')
                  ? '一覧を作った後、誰が確認しますか？'
                  : JSON.parse(prompt).相談.includes('毎週金曜')
                    ? '金曜に変更しますね。発注台帳はどこにありますか？'
                    : 'どんな形式でまとめますか？'
              : instructions.includes('直近の相談')
                ? JSON.stringify({
                    brief: '変更点の報告',
                    outcome: '変更一覧',
                    sources: [{ name: '発注台帳', scope: '変更分のみ' }],
                    rules: '確認後に報告',
                  })
                : instructions.includes('組織の設計者')
                  ? JSON.stringify({
                      title: '発注台帳の変更確認',
                      steps: [
                        { role: '照合', name: 'AIアオイ', instruction: '差異を確認' },
                        { role: '作成', name: 'AIレン', instruction: '変更を一覧化' },
                      ],
                    })
                  : JSON.parse(prompt).品質確認
                    ? JSON.stringify({ status: 'pass', reason: '原資料と一致' })
                    : JSON.parse(prompt).前工程 === '照合結果'
                      ? '変更一覧を作成しました'
                      : '照合結果'
    return Response.json({
      status: 'completed',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
    })
  }
  console.log('VIVANT_TEST_BLOCKED_FETCH')
  throw new Error('接続試験では外部通信を禁止しています')
}
