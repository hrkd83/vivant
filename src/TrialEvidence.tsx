// Some early trials embedded a structured session receipt in the middle of
// the inspector's text. Preserve that information without burying the verdict.
export function TrialEvidence({ text }: { text: string }) {
  const lines = text.split('\n')
  const record = lines.findIndex((line) => line.startsWith('実行記録 ') || line.startsWith('実行記録　'))
  if (record < 0) return <p className="portfolio-check">{text}</p>
  const notes = lines.slice(record)
  const remainder = notes.findIndex(
    (line) => line.startsWith('対象業務のモデル呼び出し') || line.endsWith('の補完が必要です。'),
  )
  const receipt = notes.slice(0, remainder < 0 ? undefined : remainder)
  if (receipt[0].startsWith('実行記録 {')) {
    try {
      const raw = JSON.parse(receipt[0].slice('実行記録 '.length))
      receipt[0] = JSON.stringify(raw, null, 2)
    } catch {
      /* Preserve free-form evidence. */
    }
  }
  return (
    <>
      <p className="portfolio-check">
        {lines
          .slice(0, record)
          .concat(remainder < 0 ? [] : notes.slice(remainder))
          .join('\n')}
      </p>
      <details className="review-trace">
        <summary>実行記録・提示した情報の範囲</summary>
        <p>{receipt.join('\n')}</p>
      </details>
    </>
  )
}
