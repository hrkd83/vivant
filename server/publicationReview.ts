import type { PresetId } from './schema.ts'

import { checkCopy } from './publicationCopy.ts'
import { reportFields, roleDuties } from './advisoryReport.ts'
export { checkCopy, hasRedaction, RedactedPublication } from './publicationCopy.ts'

function paragraphs(body: string) {
  return body
    .trim()
    .replaceAll('\r\n', '\n')
    .split(/\n[ \t]*\n+/)
}

function readDraft(input: unknown) {
  if (typeof input !== 'string') return
  let draft
  try {
    draft = JSON.parse(input)?.原稿
  } catch {
    return
  }
  if (typeof draft?.title !== 'string' || typeof draft.body !== 'string') return
  return { title: checkCopy(draft.title), body: paragraphs(checkCopy(draft.body)) }
}

// Keep the original paragraphs locally. Only explicit edits change the article.
// Condition markers are a conservative editing constraint, not a semantic test.
export function blogEdits(input: unknown) {
  const original = readDraft(input)
  if (!original) throw Error('編集する原稿がありません。')
  const editable = original.body.flatMap((p, i) =>
    /もし|仮に|なら|れば|たら|場合|ときは|ときに|限り|ただし|限って|一方で|よりも|を優先|手直し|負担/u.test(
      p,
    )
      ? []
      : [i + 1],
  )
  return {
    editable,
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['title', 'changes'],
      properties: {
        title: { type: 'string' },
        changes: {
          type: 'array',
          maxItems: editable.length,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['number', 'text'],
            properties: {
              number: { type: 'integer', ...(editable.length && { enum: [...editable] }) },
              text: { type: 'string' },
            },
          },
        },
      },
    },
    apply(value: unknown) {
      const edits = value as { title: string; changes: { number: number; text: string }[] }
      if (
        !edits ||
        Object.keys(edits).length !== 2 ||
        typeof edits.title !== 'string' ||
        /[\r\n\u2028\u2029]/u.test(edits.title) ||
        !Array.isArray(edits.changes)
      )
        throw Error('編集案の題名と変更箇所を確認してください。')
      const body = [...original.body]
      const available = new Set(editable)
      for (const change of edits.changes) {
        if (
          !change ||
          Object.keys(change).length !== 2 ||
          !available.delete(change.number) ||
          typeof change.text !== 'string' ||
          !change.text.trim() ||
          paragraphs(change.text).length !== 1
        )
          throw Error('変更できる段落と編集内容を確認してください。')
        body[change.number - 1] = change.text.trim()
      }
      const article = [edits.title.trim() || original.title, ...body].join('\n\n')
      if (/[\u0000\p{Cs}\p{Bidi_Control}]/u.test(article)) throw Error('記事の文字を確認してください。')
      return checkCopy(article)
    },
  }
}

function compareDraft(input: string, output: string) {
  const draft = readDraft(input)
  if (!draft) return
  const [title, ...lines] = output.trim().split(/\r?\n/)
  const before = draft.body
  const after = paragraphs(lines.join('\n'))
  // Only positions, never a second copy of text obscured in transit.
  const changed = []
  for (let i = 0; i < Math.max(before.length, after.length); i++) {
    if (before[i] !== after[i]) changed.push(i + 1)
  }
  return {
    題名一致: draft.title === title.trim(),
    原稿の段落数: before.length,
    編集後の段落数: after.length,
    同じ位置で一致しない段落: changed,
  }
}

export function publicationReview(id: PresetId | undefined, input: unknown, output: unknown) {
  if ((id !== 'blog' && id !== 'advisory') || typeof output !== 'string') return {}
  checkCopy(output)
  // Only certify a document that round-trips through the strict plain-text parser.
  const report = id === 'advisory' && reportFields(output)
  return {
    送信前の照合: {
      生成本文の代表的な伏字記号: '検出なし',
      ...(report && {
        役割の定義: roleDuties,
        対外発信時の最終承認: { 人間の決裁が必須: true, AI代行可: false, 決裁権限: '組織の規程を別途確認' },
        納品形式の照合: {
          形式: '平文',
          本文の行頭に各一回ある見出し: Object.keys(report).map((key) => '【' + key + '】'),
          順序: '指定順',
          確認対象: '平文から抽出した各欄。見出しと役割を付け直した結果は納品本文と完全一致',
        },
      }),
      ...(id === 'blog' && typeof input === 'string' && { 原稿との比較: compareDraft(input, output) }),
    },
  }
}
