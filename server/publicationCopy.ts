// Only inspect generated copy. A source name may legitimately be obscured.
// Paired emphasis and single asterisks are not mask markers.
export function hasRedaction(text: string) {
  const plain = text.replace(
    /(?<![\p{L}\p{N}*])\*\*([^\s*](?:[^*\r\n]*[^\s*])?)\*\*(?![\p{L}\p{N}*])/gu,
    '$1',
  )
  return /[*＊]{2,}|[█■]{2,}|\[\s*(?:redacted|masked|非表示|伏字|マスク済み)\s*\]|<(?:redacted|masked)>/iu.test(
    plain,
  )
}

export class RedactedPublication extends Error {
  readonly issue = '生成した文章に伏字が残っているため、掲載・資料作成を止めました。'
}

export function checkCopy(text: string) {
  if (hasRedaction(text)) throw new RedactedPublication()
  return text
}
