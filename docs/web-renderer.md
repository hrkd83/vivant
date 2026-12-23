# 動的ページのオフライン描画

「動的ページの取得」は任意の接続です。VIVANTの初回起動時に描画サービスは起動しません。対象ページのHTMLに必要な本文があれば、通常の「公開ページの取得」や「HTMLの部分抽出」を使います。

## 処理の流れ

1. VIVANTの[公開Web取得処理](../server/politeWeb.ts)が、利用を許可したページと同一サイト内の許可済みスクリプトを取得します。robots.txt、取得間隔、ページの利用指定をここで確認します。
2. [受付サービス](../scripts/web-renderer.mjs)が、HTTPSゲートウェイ経由でHTML、公開URL、スクリプトを受け取ります。VIVANTの利用者情報、業務資料、閲覧者のCookieは送信しません。
3. リクエストごとに[オフラインのワーカー](../scripts/web-renderer-worker.mjs)を起動します。Chromiumは受領したHTMLの中のスクリプトと、送付済みのスクリプトだけを実行できます。ワーカーは元サイトを再取得しません。
4. DOMのHTMLをVIVANTに返します。VIVANTが公開ページと同じ基準で本文と利用指定を確認して、テキストを業務に渡します。返却されたHTMLは実行可能な未検証データとして扱い、利用者の画面に直接挿入しません。

描画はページ読み込み後250ミリ秒までの短い更新を対象にします。追加のAPI通信、ログイン、フォーム送信、画面操作、ページ遷移、無限スクロール、アクセス制限の解除は行いません。表示に別のAPIや長い待機が欠かせないサイトでは、公式APIや配布資料を利用してください。

## 配置条件

受付とワーカーは専用のLinux環境に配置します。リポジトリの開発用コンテナやMac上のChromeへ業務のHTMLを転送する設定はありません。

- Node.js 24.12以降、リポジトリに導入した `playwright-core`、サポート中のChromium、`/usr/bin/bwrap` が必要です。Chromiumの実行ファイルはDebian系の `/usr/lib/chromium/chromium` を使用します。
- 非rootの専用ユーザーと、ネストした非特権ユーザー名前空間をサポートする隔離環境を使います。認証情報、個人のホーム、Dockerソケット、業務データを同じ環境に置かず、ブラウザとOSにセキュリティ更新を適用します。
- [bubblewrap](https://manpages.debian.org/testing/bubblewrap/bwrap.1.en.html)が、ネットワーク・マウント・プロセス・IPC・ユーザー・ホスト名の名前空間を分離します。読取専用の依存ライブラリ、フォント、Node.js、ワーカー、Playwrightだけを渡します。作業領域は一時的なメモリファイルシステムです。親の環境変数とAPIキーは継承しません。
- [Chromiumのサンドボックス](https://playwright.dev/docs/api/class-browsertype#browser-type-launch)を有効にします。Playwrightのオフライン設定、送信拒否、Service Workerとダウンロードの無効化、[CSPのsandbox](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/sandbox)を併用し、ドキュメントのオリジンを分離します。
- 実行環境にもメモリ、CPU、プロセス数の上限を設定します。例えば専用のsystemdユニットで `MemoryMax=1G`、`TasksMax=128`、`CPUQuota=100%`、`LimitCORE=0` を設定し、導入先で動作検証します。受付へのアクセス元はVIVANTに限定してください。

## 起動手順

1. 専用ユーザーで次のコマンドを実行します。合成HTMLを1回描画し、名前空間が使用できない場合や描画に失敗した場合は停止します。サンドボックスを無効化するフォールバックはありません。

   ```sh
   node scripts/web-renderer.mjs --check
   ```

2. 長さ32〜4096文字の印字可能なASCII文字で、256ビット以上の乱数から生成した共有キーを `VIVANT_WEB_RENDERER_KEY` としてシークレット管理からサービスに渡します。次のコマンドで起動すると同じ事前確認を実行し、成功時のみ `127.0.0.1:4371` で待ち受けます。

   ```sh
   node scripts/web-renderer.mjs --serve
   ```

3. 信頼するHTTPSゲートウェイの固定パスを同一ホストの `POST /render` に転送します。TLS証明書を検証できる公開形式のDNS名を使います。ゲートウェイで送信元制限と流量制限を行い、Authorizationヘッダー、本文、応答をログやキャッシュに残しません。共有キーをBearerトークンとして照合します。リクエスト単位の電子署名は使用していません。
4. VIVANTの実行環境に同じ `VIVANT_WEB_RENDERER_KEY` と固定HTTPS URLの `VIVANT_WEB_RENDERER_URL` を設定します。利用する公開ページと条件を業務設計で明示し、隔離試行で本文の抽出結果を確認します。接続設定がなければ動的ページの取得は利用できません。

## 通信契約と検証

入力は `application/json` です。以下は外部通信を伴わない合成入力です。

```json
{
  "url": "https://renderer.example/news",
  "network": "deny",
  "html": "<main></main><script src=\"/app.js\"></script>",
  "scripts": [
    {
      "url": "https://renderer.example/app.js",
      "text": "document.querySelector('main').textContent = '表示しました'"
    }
  ]
}
```

成功時に `{"html":"…"}` を返します。HTMLは4 MiBまで、スクリプトは同じオリジンの最大3本・合計512 KiBまで、入力JSONは合計6 MiBまで、出力JSONは4 MiBまでです。受付1プロセスにつき同時1件で、ワーカーは11秒で打ち切ります。認証失敗は401、実行中の追加要求は429、隔離または描画失敗は502です。自動再送はしません。

`node --test scripts/web-renderer.test.mjs` は、固定の合成ページでのJavaScript実行・通信遮断・Cookieとストレージの利用拒否、受付の認証・入力検証・同時実行制御を確認します。Macでの単体試験はChromeとローカルHTTP受付を個別に使うため、導入先でのLinux名前空間の確認には上記の `--check` を使ってください。
