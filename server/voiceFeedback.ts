// Shared by Live and the text advisor. Never echo a provider error, the
// rejected answer or a value supplied by the browser into either prompt.
export function failureMessage(issue?: string): string {
  switch (issue) {
    case 'response':
      return 'ごめん、回答の形式が合わなくて、内容を確認できなかったよ。'
    case 'connection':
      return 'ごめん、通信がうまくいかなくて、確認できなかったよ。'
    case 'request':
      return 'ごめん、接続先が依頼を受け付けなかったので、確認できなかったよ。'
    case 'model':
      return 'ごめん、回答を作る途中でエラーが起きて、確認できなかったよ。'
    case 'runtime':
      return 'ごめん、確認の処理が途中で止まって、結果を受け取れなかったよ。'
    default:
      return 'ごめん、今回は確認できなかったよ。'
  }
}

export type VoiceFeedback = {
  結果: '回答' | '確認失敗'
  終了理由?: string
  音声側への通知: '受付済み' | '受付失敗' | '送信済み・受付未確認'
}
