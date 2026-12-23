# VIVANT 旧ローカル試作

広報原稿の検査・承認と架空の通知の集約を再現するための保存版です。画面、API、台帳、検証スクリプトはこのディレクトリにまとめています。VIVANT 本体はこれらを読み込みません。

## 起動

以前の台帳がある場合、起動前に[旧保存先からの移行](../../docs/local-guide.md#migration)を確認してください。保存先の環境名は本体と共通の `AZURE_ENV_NAME` で、既定値は `dev` です。

Node.js 24.12 以降と pnpm を使います。リポジトリのルートから次の順に実行してください。

```sh
cd examples/legacy-local
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

- [旧版の通常画面](http://127.0.0.1:4417/#home)では、初回は部門・社員・記事・案件が空です。
- [旧版の演習画面](http://127.0.0.1:4417/?demo=1#home)では、広報原稿3件と架空の通知6件を使えます。NEC の原稿を訂正・承認して原典の更新を模擬するか、調査を割り当てて通知を再集約してください。再読み込み後も状態が残り、旧版の通常画面には反映されません。

サーバーはループバックで待ち受けます。旧版の保存先はリポジトリ直下の `.local/dev/state/legacy/` で、通常と演習の台帳は別テーブルです。ポートと保存先を変更する場合は `VIVANT_LEGACY_PORT` と `VIVANT_LEGACY_DATA` を使います。`VIVANT_LEGACY_DATABASE_URL` を指定すると PostgreSQL に書き込むので、旧版専用のデータベースを指定してください。VIVANT 本体の接続先や実データは使用しないでください。

画面の開発時には、上記のサーバーを標準ポートのまま起動し、別のターミナルでこのディレクトリから `pnpm dev` を実行します。[開発画面](http://127.0.0.1:5273/?demo=1#home)の API はポート 4417 に転送されます。

## 検証

- `pnpm test` で単体テストを実行します。RSS と Azure OpenAI の応答にはモックを使います。
- `pnpm build` 後の `pnpm smoke` は Chrome と一時データベースを使い、サーバー再起動後の保存状態も検査します。必要に応じて `CHROME_PATH` でブラウザーの実行ファイルを指定できます。
- `node scripts/verify-live.mjs` は実際に OpenAI と Google の公開 RSS に接続する任意の検証です。メモリー上の専用台帳を使います。

画面の「朝の業務を実行」「最新ニュースを取得」でも公開 RSS に接続します。草稿生成は `VIVANT_AZURE_ENDPOINT`、`VIVANT_AZURE_KEY`、`VIVANT_AZURE_DEPLOYMENT` の設定があるときに選べます。実行を確認すると、発表元・日付・原典 URL・根拠を Azure OpenAI に送ります。承認した原稿を外部に投稿する処理はありません。

画像とオフィスの図はリポジトリ内の [共通素材](../../docs/assets/) を参照します。通知集約にはビルド済みの [Rust ワーカー](../../worker/README.md) があればそれを使い、未ビルドの場合は TypeScript で集約します。どちらの参照先も元の位置に置いたまま検証できます。
