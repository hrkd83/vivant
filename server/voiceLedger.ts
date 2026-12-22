import type { Context } from './advisorRoute.ts'

// Only direct, unqualified reads may skip model routing. Remove speech fillers,
// then consume the whole request. Filters, changes and compound questions must
// leave unmatched text so a partial inventory never answers the wrong question.
function inventoryScope(text: string) {
  const question = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\[(?:sigh|clear throat|breath|laugh)\s*\]/g, '')
    .replace(/[\s、。,.?!]/gu, '')
    .replace(/えー?っと|えーと|あー|(?:そしたら|じゃあ)ね?|なんか|ちょっと/g, '')
    // Only join the misheard 「の中」「に定義」 when the speaker
    // restates the question as an explicit inventory request.
    .replace(/の中未定義(?=されて(?:いる|る)業務委託を?受けて(?:いる|る)業務)/u, 'の中に定義')
    .replace(/vivan(?=の|に|で)/gu, 'vivant')
    .replace(
      /^(?:さあ?|ねえ?|あの|この|ここ|今|いま|現在|(?:vivant|(?:ビ|ヴィ)(?:バ|ヴァ)ン)(?:の中|の)?|プラットフォーム(?:上)?|では?|には?)+/u,
      '',
    )
    .replace(
      /(?:か)?(?:それを)?(?:教えて|調べて|見せて|挙げて|確認して|知りたい)(?:ほ(?:しい(?:です)?)?|ください|くれる|もらえる|くれますか|もらえますか)?$/u,
      '',
    )
    .replace(/(?:仕事|お仕事)/gu, '業務')
  const subject = question
    .replace(/個別[にの]?/gu, '')
    .replace(/(?:委託を?受けて|受託して|委託して|委託されて|受けて)(?:いる|る)/gu, '受託')
    .replace(/委託された|委託した|委託済みの?/gu, '受託')
    .replace(/(?:登録|実装|定義|用意|設定)(?:されて(?:いる|る)|してある|した|済みの?)/gu, '登録')
    .replace(/(?:登録|定義)業務(?:と|や|つまり)?(?=(?:受託|委託)業務)/gu, '')
  const listing =
    /^(?:どういう|どんな|どの)業務が(?:(?:登録|実装|定義|用意|設定)されて(?:いる|る|います)|登録|ある|あります)か?$/u.test(
      subject,
    ) ||
    /^(?:どういう|どんな|どの)業務を(?:受託|委託|登録|定義)して(?:いる|る|います)か?$/u.test(subject) ||
    /^(?:受託|委託|登録)?業務(?:の一覧|一覧|名の一覧)(?:を|は)?$/u.test(subject) ||
    /^(?:受託|委託|登録)?業務(?:って|は|が|には)?(?:何|なに|どんなもの)(?:が)?(?:ある|あります|登録されています)?(?:の|か)?$/u.test(
      subject,
    ) ||
    /^(?:受託|委託|登録)業務を$/u.test(subject)
  const countOnly =
    /^(?:受託|委託|登録)?業務(?:って|は|が)?(?:全部で|合計)?(?:何件|何個|いくつ)(?:ある|あります)?(?:の|か)?$/u.test(
      subject,
    )
  if (listing || countOnly) return { individualOnly: question.includes('個別'), countOnly }
}

export function voiceLedgerAnswer({ 相談, 組織情報 }: Context): string | undefined {
  const ledger = 組織情報?.台帳
  if (ledger?.対象 !== '全体') return
  const scope = inventoryScope(相談)
  if (!scope) return
  const total = ledger.集計?.委託業務
  const rows = ledger.業務
  if (
    !Number.isSafeInteger(total) ||
    total < 0 ||
    !Array.isArray(rows) ||
    !Number.isSafeInteger(ledger.省略件数) ||
    ledger.省略件数 < 0 ||
    rows.length + ledger.省略件数 !== total
  )
    return
  if (!total) return '台帳に登録されている業務はまだないよ。'
  const presets = ledger.集計.標準定例 ?? 0
  if (!Number.isSafeInteger(presets) || presets < 0 || presets > total) return
  const individual = total - presets
  if (ledger.集計.個別委託 !== undefined && ledger.集計.個別委託 !== individual) return
  const count = scope.individualOnly ? individual : total
  const summary = scope.individualOnly
    ? '個別の委託は' + individual + '件だよ。'
    : presets === total
      ? '個別の委託は0件で、登録されているのは標準定例の' + total + '件だよ。'
      : '登録は' + total + '件で、標準定例が' + presets + '件、個別の委託が' + individual + '件だよ。'
  if (!count || scope.countOnly) return summary
  // Use only the redacted ledger names. Preserve the breakdown even if details
  // were omitted for length or privacy, and never read out internal errors.
  const names: string[] = []
  for (const row of rows) {
    if (scope.individualOnly && row?.区分 !== '個別委託') continue
    const title = row?.依頼
    if (
      typeof title !== 'string' ||
      !title.trim() ||
      title === '非表示' ||
      title.endsWith('…') ||
      /[\p{Cc}\p{Cf}\p{Cs}]/u.test(title)
    )
      continue
    const name = '「' + title.replace(/[「」]/g, '') + '」'
    if (summary.length + [...names, name].join('、').length > 135) break
    names.push(name)
  }
  if (!names.length) return summary + 'この一覧では名前までは確認できないよ。'
  return summary + (names.length < count ? '一部を挙げると、' : '') + names.join('、') + 'だよ。'
}
