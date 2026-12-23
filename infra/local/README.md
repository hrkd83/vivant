# VIVANT をローカルのコンテナで起動する

<a id="requirements"></a>

## 実行環境を選ぶ

Linux amd64のコンテナを実行できるDockerとComposeを用意します。アプリとPostgreSQLはコンテナ内で動きます。画面からモデルを設定する場合、PCにNode.jsやPythonをインストールする必要はありません。

| 環境 | 起動前に確認すること |
| --- | --- |
| Windows | Docker DesktopでLinuxコンテナを使う場合はPowerShellなどで実行します。WSL 2内のDocker Engineを使う場合は、対象のディストリビューションのシェルで実行します。 |
| macOS | Docker DesktopやOrbStackなどを起動します。Apple SiliconではLinux amd64イメージを実行できる設定が必要です。 |
| Linux | Docker Engineを起動し、実行するアカウントでDockerとComposeを利用できることを確認します。ARM端末ではamd64のエミュレーションが必要です。 |

初回はイメージと依存パッケージを取得します。Dockerの保存先に空き容量があるか確認してください。仮想ディスクを使う環境では、仮想ディスクのファイルを置く物理ドライブの空き容量も確認します。

## 共通の起動手順

リポジトリのルートで実行します。複数のDocker環境を使う場合は、`docker context show` で接続先を確認してください。

```sh
docker info
docker compose version
docker compose config --quiet
docker compose up --build -d --wait
docker compose ps
```

`app` と `postgres` がともに `healthy` になったら、ブラウザで[初期設定](http://127.0.0.1:4317/#setup)を開きます。[停止と再開](#停止と再開)の操作も各環境で共通です。

<details>
<summary>WSL 2でシェルを閉じると台帳に再接続中と表示される場合</summary>

WSL内のDocker Engineを使う場合、最後のシェルを閉じるとWSLが自動終了してコンテナも停止することがあります。起動後、同じWSLのシェルで次のコマンドを実行し、端末を開いたままにします。

```sh
docker compose wait postgres
```

別の端末から同じ環境で `docker compose stop` を実行すると、DBが停止して待機も終わります。

</details>

<details>
<summary>Pythonパッケージの取得時に追加のCA証明書が必要な場合</summary>

組織のネットワークなどで `uv` が `UnknownIssuer` を報告する場合は、信頼済みのCA証明書一式（PEM形式）を指定できます。`/path/to/ca-bundle.pem` は実際のファイルに置き換えてください。秘密鍵は含めません。BuildKitは依存パッケージの取得時だけファイルをマウントします。

```sh
docker build --platform linux/amd64 --secret id=build_ca,src=/path/to/ca-bundle.pem -t vivant:prototype-local .
docker compose up --no-build -d --wait
```

</details>

<details>
<summary>起動後のモデル接続に社内CA証明書が必要な場合</summary>

`build_ca` の指定はビルド時だけ有効です。社内CAが必要な環境では、TLS証明書の検証を有効に保ち、アプリのNode.jsに信頼済みのCA証明書を追加します。秘密鍵を含まない公開証明書（PEM形式）だけを読み取り専用でマウントします。

リポジトリ直下の `compose.override.yaml` に次の設定を記載します。通常の `docker compose up` で自動的に読み込まれ、Gitの管理対象からは除外されます。`source` はmacOSやWSLなど、Dockerを実行する環境で参照できるファイルの絶対パスに置き換えてください。

```yaml
services:
  app:
    environment:
      NODE_EXTRA_CA_CERTS: /run/vivant/ca.crt
    volumes:
      - type: bind
        source: /path/to/company-ca.crt
        target: /run/vivant/ca.crt
        read_only: true
        bind:
          create_host_path: false
```

PostgreSQLが起動中なら、次のコマンドでアプリだけに設定を反映してから、画面で「接続確認」を再実行します。

```sh
docker compose up -d --no-build --no-deps --wait app
```

</details>

## モデルを画面で設定する

初回は承認済みの定例6件と専用スレッドを用意し、モデル台帳の更新業務が公式表を取得します。新規環境の利用許可は0件です。[初期設定](http://127.0.0.1:4317/#setup)で会話、定例実行、経営ボードのモデルの[エンドポイント・配備名・認証](../../docs/plugin-auth.md)を登録し、利用を許可します。企業の原則を登録して「自動運用を開始」を押すまで定例業務は待機します。

社内ゲートウェイを使う場合は「API Management（APIM）」を選び、「ゲートウェイURL」に会社から案内されたベースURLを入力します。画面に出るPOST先のドメインとパスを確かめてから「購読キー（直接入力）」でキーを入力します。「接続確認」は任意です。試験用の入力で実際のAPIを呼び出すため、料金が発生する場合があります。

直接入力ならサーバー設定は不要です。サーバーで購読キーを管理するときは[接続先とキーの環境変数](../../docs/connections.md#社内apimに切り替える)を設定し、「購読キー（サーバー設定名）」を選びます。

ローカルコンテナのEntra IDには、アプリ用のサービスプリンシパルまたはフェデレーションを利用できます。アプリコンテナだけに起動時設定を渡します。たとえばリポジトリ外で権限を絞ったCompose用ファイルを用意し、`services.app.env_file` に資格情報ファイルを指定して `docker compose -f compose.yaml -f /path/to/override.yaml up -d --wait` で起動します。標準ComposeはホストのAzure資格情報を引き継ぎません。

購読キーやAPIキーを画面から直接登録するときは、暗号文をPostgreSQL、暗号鍵をアプリ専用の `vivant-local_plugin_keys` ボリュームに保管します。バックアップは別々に管理してください。鍵を失うとキーの再入力が必要です。

## 既存のFoundryでハヤトと話す

以下では既定の環境名 `dev` を使います。別の環境では、ホスト側で指定した `AZURE_ENV_NAME` に合わせてください。[既存の設定ファイルの移行](../../docs/local-guide.md#migration)はホスト側の作業です。Composeの台帳・暗号鍵用のボリューム名は環境名を変えても同じです。

Node.js 24.12以降、pnpm、ログイン済みのAzure CLI、Unixソケット（`unix:///`）で接続できるローカルのDockerを同じ環境に用意します。WindowsではWSL内で実行してください。この接続コマンドはWindowsの名前付きパイプやリモートのDockerには対応していません。[接続設定](../../docs/connections.md#foundry)の `.local/dev/secrets/ai.json` で、テキストと音声、設定済みならDecisionにも同じ `resource` と `keyResourceGroup` を指定します。`organization.text` と `organization.voice` にはそれぞれ許可したリソース名とデプロイ名が必要です。対象Foundryのキーを取得できるアカウントで実行してください。

リポジトリのルートで初回とコード変更時にイメージをビルドし、接続コマンドでアプリとDBを起動します。

```sh
docker compose build app
pnpm container:foundry
docker compose ps
```

新規導入時は上記のモデル登録で既存設定からLunaとLiveを選び、それぞれの利用を許可します。[連絡官](http://127.0.0.1:4317/#liaison)で相談を送信します。同じスレッドで「音声を開始」または「続きから話す」を選び、ブラウザにマイクの利用を許可してください。ブラウザはWebRTCでLiveと通話し、発言の文字起こしとテキストは同じ相談の記憶に保存されます。起動前から画面を開いていた場合は再読み込みしてください。

[接続コマンド](../../scripts/container-foundry.mjs)は実行端末で設定を検証し、Azure CLIで取得したキーと設定を標準入力経由でローカルのアプリに渡します。コンテナの環境変数に入るのは照合用のハッシュです。キーはアプリのメモリに保持します。イメージ、台帳、ブラウザには保存せず、端末のAzure CLI認証ディレクトリも共有しません。Azure上のリソース作成・変更は行いません。実際にモデルを使用すると従量料金がかかります。

## ローカル環境の構成

既存サーバーが4317番を使用中なら `VIVANT_LOCAL_PORT=4327 pnpm container:foundry` で別ポートを指定できます。ポートを変えた場合は以降のCompose操作でも同じ環境変数を使ってください。

- [Compose](../../compose.yaml)で起動するプロジェクト名は `vivant-local` です。アプリはAzure用と同じ[Linux amd64イメージ](../../Dockerfile)を非rootで使用します。PostgreSQL 17はホストのCPUに合わせます。
- アプリの公開先はループバックアドレス（`127.0.0.1`）です。DBはネットワークを無効にし、アプリには専用ソケットのボリュームを読み取り専用でマウントします。[ローカル用の接続規則](pg_hba.conf)はソケットを持つアプリの `vivant_app` に専用DBだけを許可します。別のコンテナにはこのボリュームを共有しないでください。管理接続にはPostgreSQLコンテナ内のpostgresユーザーを使います。
- 台帳はDockerの `vivant-local_pgdata` ボリュームです。従来のPGlite台帳とは独立しており、新規環境は定例業務と常設のAI社員で起動します。
- 通常版と同じブラウザのポートを使うと、以前選んでいたスレッドのURLがブラウザに残ることがあります。作戦室から入り直してください。

## 停止と再開

`docker compose stop` で停止します。アプリの再起動時にはメモリ上のキーが消えるため、再開時やキー更新後は `pnpm container:foundry` を実行してください。`docker compose up -d --wait` で再開するとモデルは未接続になります。

`docker compose down` でコンテナを取り除いた後も、同じプロジェクト名で起動すればボリュームから復元します。`--volumes` は保存データも消すため、通常の停止には使いません。DBは接続を切るとアプリも終了するため、再起動するときは2サービスを一緒に扱います。

## 業務の試行と環境の分離

1つの環境で1つの組織を運用します。再編候補の[サンドボックス試行](../../docs/board.md#portfolio)は同じ環境で候補ごとに行います。現行の社員配置は維持し、保存した入力を使います。試行専用の常設コンテナや台帳は不要です。開発・ステージング・本番はそれぞれ別の環境として用意します。

## コンテナ結合試験

macOSの音声合成コマンド（`say` と `afconvert`）を使う実モデルの有料試験は `pnpm container:foundry --verify-real` です。ビルド済みイメージと専用の一時DBを使います。Chromeに日本語合成音声を入力し、テキストから通話への引き継ぎ、WebRTCの音声受信、再読み込み後の通話内容のテキストでの想起を確認します。物理マイクは使いません。終了時に試験用のコンテナとボリュームを削除します。

外部モデルを呼び出さずに検証する場合は次を実行します。

```sh
pnpm container:check
```

イメージをビルド済みの状態で、ChromeとNode.js、pnpmの依存パッケージを使います。[試験](../../scripts/check-containers.mjs)は毎回新しいプロジェクト名、ポート、ボリュームで起動します。試験用の外部モデル応答だけを模擬し、実際の画面、API、Microsoft Agent Framework、PostgreSQLを使います。7画面、会話、要件整理、業務登録を確認します。DBの発言数と業務IDを照合し、両コンテナを再作成して同じ社員ID・会話・業務を再確認します。作戦室と承認一覧に組織の切り替えがなく、旧APIからデータを参照・操作できないことも確認します。最後に試験専用のコンテナとデータを削除します。

[Azure試作の構成](../README.md)ではDB接続をマネージドIDとTLSに切り替えます。ローカルでの試験にはAzure上の認証・配備・Hosted Agent連携の確認は含みません。

## 本部12人を独立コンテナで検証する

[Composeの追加設定](../../compose.hosted.yaml)で本体を0.5 vCPU・1 GiB、ハヤトを0.25 vCPU・512 MiBに制限します。本体とハヤトは専用ネットワーク上のWebSocketで通信します。ハヤトの8088番ポートをホストに公開せず、DBへの経路とモデルの認証情報は本体側に限定します。

```sh
docker compose -f compose.yaml -f compose.hosted.yaml build app hayato
pnpm container:check --hosted
```

試験用の別プロジェクトと一時DBを使い、模擬モデルで委託と復元を確認します。ローカルのサービス名は従来の `hayato` です。1個の本部用コンテナでAIハヤト、専門担当4人、品質管理担当2人、経営ボード5人のWebSocketを受け付け、社員ごとに独立したAgent Frameworkインスタンスとセッションを生成します。専門担当・品質管理担当・経営ボードは最大3人ずつ同時に呼び出し、社員ID、提案と採用、回収まで確認します。ハヤトはブラウザで会話と委託の引き継ぎを確認します。Azureでは同じイメージを社員ごとに個別登録します。macOSで既存の接続設定を使う場合、`pnpm container:foundry --hosted --verify-real` で実モデルのテキスト・音声と双方向の記憶共有を試せます。外部モデルの料金が発生します。試験終了時に一時環境を片付けます。

常用するローカル環境で分離構成を選ぶ際は、進行中の操作を終えてから `pnpm container:foundry --hosted` を使います。停止は `docker compose -f compose.yaml -f compose.hosted.yaml stop` です。ローカルのハヤトはコンテナ起動中、各処理で個別の接続を受け付けます。Foundryへの登録や課金セッションの開始・停止は[Azure専用の設定](../hosted.md)で行います。

## 長時間処理の検証

`node scripts/check-long-operation.mjs` は一時台帳、ローカルのモデル応答サーバー、VIVANT本体を別に起動します。追加で `--five-minutes` を付けると、最初のモデル応答を310秒遅らせます。202受付、状態照会、成果物が一度だけ保存されること、次の処理を明示中止できることを検証します。Azureの実リソースを使用しません。
