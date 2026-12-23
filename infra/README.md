# VIVANT を Azure で試すための構成

[Azureの実行経路と権限を図で見る](../docs/vivant-guide.html)

既存の[Copilot Studio](../docs/copilot-studio.md)は `copilotStudioBindings`、`copilotStudioBlueprintId`、`powerPlatformAppId` と、本人認証を使う場合の `copilotStudioClientId` で指定します。GraphやPower Platformの権限付与とCopilot Studioの無人実行用Jobは導入企業が用意します。

**[Foundry IQ](../docs/foundry-iq.md) は標準構築です。** 専用のAzure AI Searchを非公開で作り、同期用のContainer Apps Jobが索引とナレッジベースを初期化します。承認済み業務の知識は15分ごとに自動同期します。内部検索先の登録とキー設定は不要です。全社文書の参照は別の外部接続と `enterpriseKnowledgeRetrieval` で追加できます。

**目的は1社、試用者1人の環境で、VIVANT本体から業務を引き継ぎ、会話を再開できることを確かめることです。** まず本体とDBを起動し、次にハヤトを最初のHosted Agentとして検証します。ここに記載するのは試作のための接続だけです。本格開発を決めた時点で、開発環境も含めてプロダクト全体のネットワークを設計します。

**現状**　[ローカルのコンテナ環境](local/README.md)でLinux amd64イメージをビルドしました。PostgreSQL 17を使い、模擬応答で業務登録とコンテナ再作成後の復元を、既存Foundryの実モデルでハヤトとのテキスト・音声会話と双方向の記憶共有を確認しました。本体とAI社員用ランタイムは別イメージです。専用Foundryへの登録・Entra照合とセッション停止はローカルでAPIの応答を模擬しました。Azureでのリソース作成、実データの移行、イメージの配信、ハヤトの登録は行っていません。[東日本の料金試算](cost.md)に基盤とモデルの内訳があります。

```mermaid
flowchart TB
    Person["試用者1人"] -->|"access 段階のみ・HTTPS"| Auth
    Login["Microsoft Entra ID"] -->|"サインイン"| Auth
    subgraph RG["VIVANT 専用のリソースグループ"]
      Auth["Container Apps 組み込み認証"] --> App["VIVANT 本体<br/>React・Node.js・Python"]
      App -->|"マネージド ID・TLS"| PG[("PostgreSQL 17<br/>スレッド・発言・業務・社員・履歴")]
      ACR["Container Registry Basic"] -->|"イメージ取得"| App
      ACR -->|"本体と同じイメージ"| Job["Container Apps Job<br/>任意の間隔で起動"]
      Job -->|"予定と進捗を照合"| PG
      ACR --> Sync["知識同期 Job<br/>初回と15分間隔"]
      Sync -->|"台帳と公開範囲を照合"| PG
      Sync -->|"同期専用IDで初期化と差分反映"| IQ["専用Azure AI Search<br/>Foundry IQ"]
      App -->|"読み取り専用"| IQ
      Job -->|"読み取り専用"| IQ
      subgraph Foundry["VIVANT 専用 Foundry"]
        Project["プロジェクト"] --> Staff["担当者別 Hosted Agent<br/>本部12人・委託業務の担当・試行専任の担当"]
      end
      App <-->|"WebSocketで実行・APIで停止"| Staff
      Job <-->|"定期実行時も同じ照合"| Staff
      ACR -->|"共通の実行イメージ"| Staff
    end
    App -->|"本体のマネージドIDで推論を要求"| External["既存のモデル提供用 Foundry"]
    App -->|"購読キー"| Gateway["既存の APIM"]
    Job -->|"購読キー"| Gateway
    Gateway --> External
    Person <-->|"音声・WebRTC"| External
    Staff -.->|"登録ごとに固有のID"| AgentID["Microsoft Entra Agent ID"]
    App -->|"セッション開始前に有効性を確認"| Graph["Microsoft Graph"]
    Job -->|"同じマネージドIDで確認"| Graph
    Graph --> AgentID
```

[本部、委託、試行の各担当](hosted.md)を専用Foundryに1人ずつ登録し、固有のEntra Agent IDを対応付けます。本体と定期ジョブは、各セッションの開始前にFoundryの登録とMicrosoft Graph上の有効なIDを照合します。未登録や照合失敗のまま本体内で代替実行することはありません。Entraのサインイン用アプリとDB管理グループは別途用意します。会話と業務の状態はVIVANTの台帳に残るため、Foundry側のセッション停止後も相談を再開できます。

## 配備設定を用意する

[azure.yaml](../azure.yaml) の `azd up` は `azd provision` を呼び出します。各回の配備内容は `phase` で選びます。最初は PowerShell 7.4 以降で、リポジトリ直下から次の準備と検査を行います。この時点では Azure のリソースは作成されません。

```powershell
./scripts/deployment/validate-params.ps1 -Profile dev
./scripts/deployment/prepare-local-environment.ps1 -EnvironmentName dev -Profile dev
$env:AZURE_ENV_NAME = 'dev'
```

| 場所 | 用途 |
| --- | --- |
| [params](../params/) | [dev](../params/dev.example.json)・[stg](../params/stg.example.json)・[prod](../params/prod.example.json) の架空例と[入力規則](../params/params.schema.json)。実値は公開例に書き込みません。 |
| `.local/<環境名>/params.local.json` | 配備先、名前、ネットワーク、DB管理グループ、配備段階を記入します。秘密値は含めません。 |
| [config](config/) | `configFile` が選ぶ標準設定です。パスは公開例のある `params/` を起点とし、ローカルに展開しても変えません。 |
| [config/capacity](config/capacity/) | [Container Apps](config/capacity/container-apps.json)・[PostgreSQL](config/capacity/postgresql.json)・[ACR](config/capacity/container-registry.json) ごとに、[容量定義](modules/capacity.bicep) が `common` に `profiles.<capacityProfile>` を重ねます。 |
| [main.bicepparam](main.bicepparam) | `AZURE_ENV_NAME` で選択した JSON を [main.bicep](main.bicep) に渡します。本体の配備時に `VIVANT_LOGIN_CLIENT_SECRET`、APIMを使う場合は `VIVANT_APIM_KEY_MAIN` もセキュアパラメーターとして受け取ります。 |

`environmentName` は英小文字で始まる英小文字・数字の1〜4文字です。`productName` は英小文字で始まる1〜12文字で、数字と単語間のハイフンも使えます。`dev` と `vivant` の場合、専用リソースグループは `rg-dev-vivant-svc`、本体は `dev-vivant-<suffix>`、DBは `pg-dev-vivant-<suffix>` となります。環境名と容量設定は別々に選べます。例として、環境名 `qa1` にプロファイル `stg` を指定できます。

3つのプロファイルは同じ試作容量で始まります。`prod` を選んでも高可用性や複数レプリカは有効になりません。容量の変更は `@onlyIfNotExists()` を付けた既存リソースには反映されません。

## 何が作られるか

| 定義 | 用途と試作の初期値 |
|---|---|
| [main.bicep](main.bicep) | サブスクリプションを対象に専用の `rg-<environmentName>-<productName>-svc` を新設。既存のモデル提供用FoundryとAPIMは管理対象外 |
| [runtime.bicep](modules/container-apps/runtime.bicep) | Container Apps環境のConsumptionプロファイル、アプリ専用のユーザー割り当てマネージドID、ACR Basic。アプリとFoundryプロジェクトのIDにレジストリ単位でAcrPullを付与 |
| [app.bicep](modules/container-apps/app.bicep) | 0.5 vCPU、1 GiB、0〜1レプリカ、ポート4317。組み込み認証と送信元IPv4を試用者に限定。起動・準備・生存確認はTCP |
| [定期実行](#azure-schedule) | 同じ環境・ID・ダイジェストの Container Apps Job。自動起動は既定で無効。外部向けの HTTP 入口はありません。 |
| [postgres.bicep](modules/services/postgres.bicep) | PostgreSQL Flexible Server 17、B1ms、32 GiB、単一構成、バックアップ7日。Entra認証専用。アプリDBは `vivant`。[会話の保存設計](../docs/chat-storage.md) |
| [knowledge.bicep](modules/services/knowledge.bicep) | 組織専用のAzure AI Search、Private Endpoint、DNS、同期IDと権限。容量は [search.json](config/capacity/search.json) で指定 |
| [foundry.bicep](modules/services/foundry.bicep) | アカウントとプロジェクト、各マネージドID、Private EndpointとDNS。キー認証・公開アクセスは無効。Agent Serviceは[プラットフォーム管理のデータ領域を使う構成](https://learn.microsoft.com/en-us/azure/foundry/agents/concepts/networking-options)を想定 |
| [network.bicep](modules/network/network.bicep) | 試作用VNet。アプリ、DB、エージェント、Private Endpointの4つに分ける。DB・Foundry・AI Searchの名前解決用ゾーンは各モジュール内で定義 |

ACRは認証付きの公開エンドポイントを使い、匿名取得と管理者アカウントを無効にします。アプリへのアクセスは後述の手順で段階的に開きます。一度作成すると、待機中もAzure AI Search、DB、ACR、Private Endpoint、DNS、[Container Apps環境に付随するロードバランサー等](https://learn.microsoft.com/en-us/azure/container-apps/custom-virtual-networks)に費用が発生し得ます。試作のための稼働期間と終了後に残すデータを配備前に決めます。

## ローカルで検査する

プロジェクトのルートから実行します。Bicep CLIはPATH、`~/.azure/bin`、または `BICEP_BIN` で指定します。

```sh
pnpm infra:check
pnpm build
pnpm test
```

[静的検査](../scripts/check-azure-infra.mjs)は一時フォルダーで3環境の公開例を使ってパラメーターファイルを検査します。実際の `.local/` は読みません。Bicep全ファイルをlintし、mainをARMテンプレートに変換してリソースの種類、公開条件、DB・認証設定、ロールと出力を検査します。mainとappで受け取るモデルIDも[本体のモデル一覧](../server/modelCatalog.ts)と照合します。Azureの権限、リージョン、実際の配備状況や疎通は検査対象外です。

PostgreSQL 17の `initdb`、`pg_ctl`、`psql` がPATHにあるMacまたはLinuxでは `pnpm postgres:check` を実行できます。[DB結合試験](../scripts/check-local-postgres.mjs)は一時ディレクトリ内に専用クラスタを作り、Unixソケットだけで接続します。Entra拡張の応答を模擬し、初期SQLの再適用と別IDの拒否、二重起動の防止、音声字幕とテキストの並行追記・再送、ページング、再起動、アーカイブと消去を検査します。既存の接続先や台帳は使用しません。

コンテナをビルドできる端末では次を追加で実行します。[Dockerfile](../Dockerfile)は画面とAPI、同梱のMicrosoft Agent Framework実行環境を組み立て、非rootでモジュールを読み込みます。[送信するファイル](../.dockerignore)にローカルDBやAI接続設定は含めません。

```sh
docker compose -f compose.yaml -f compose.hosted.yaml build app hayato
pnpm container:check --hosted
```

## Azureで確認するときの順序

配備は別途承認を受けた後に実施します。次の3段階は同一の `main.bicep` と同じ識別子を使います。**前段の合格は手動で確認します。** Bicepは過去の検証結果を判定しません。段階を戻しても作成済みリソースは自動削除されません。

### 1. 基盤のみを新設する　`phase=foundation`（既定）

- `subscriptionId`、`tenantId`、`location` を実際の配備先に合わせます。全サービスと Hosted Agent の提供地域・利用枠、リソースプロバイダー、ロール割り当て権限を確認します。
- `installationId` は秘密を含まない1〜64文字の識別子です。サブスクリプション、製品名、環境名、リージョンと合わせて13文字の接尾辞を計算します。更新時に変更すると、同じリソースグループに別のリソースが作られます。
- `network.addressSpaces` に他の接続先と重複しないプライベート IPv4 CIDR を1件、/19以上の広さで指定します。`network.subnetPrefixes` にはその中で互いに重複しない `agents`（/20）、`containers`（/23）、`postgres`（/24）、`endpoints`（/24）を、それぞれ括弧内の広さ以上で指定します。
- `adminGroupObjectId` と `adminGroupName` は、専用の Entra DB 管理グループのオブジェクトIDと表示名です。初期SQLの適用と専用 Foundry への登録に使う管理端末は VNet 内の名前解決と通信が必要です。
- 初回はリソースグループを含め全て新規とします。[`@onlyIfNotExists()`](https://learn.microsoft.com/en-us/azure/azure-resource-manager/bicep/resource-declaration#onlyifnotexists) でも既存の親に子リソースを追加できるため、名前の衝突がある場合は配備前に環境名や製品名を見直します。

Azure CLI と Azure Developer CLI で、テナント・サブスクリプション・環境名をそろえます。次は初回の基盤のみをプレビューする例です。Azure CLI は対象のサブスクリプションを事前に選択してください。

```powershell
./scripts/deployment/validate-params.ps1
$settings = Get-Content -Raw ".local/$env:AZURE_ENV_NAME/params.local.json" | ConvertFrom-Json
az deployment sub what-if --subscription $settings.subscriptionId --location $settings.location --parameters infra/main.bicepparam
```

変更内容と費用を確認してから、配備する段階で `azd provision -e dev` を実行します。`dev` は選んだ環境名に置き換えます。配備前のフックも [validate-params.ps1](../scripts/deployment/validate-params.ps1) を実行します。

- 基盤の出力から `resourceGroupName`、`registryServer`、`projectEndpoint` とDB情報を照合します。この段階ではアプリは作成されません。

### 2. DBを初期化し、非公開で本体を配置する　`phase=application`

1. 試作VNetへ到達できる管理端末を別途確保し、[初期設定手順](postgres.md)に従って [postgres.sql](postgres.sql) を適用します。使うのは出力 `appPrincipalId` です。DBには空の台帳を作ります。作業端末からの接続経路やSQLの実行環境はBicepでは作成しません。
2. ビルド済みのイメージを専用ACRの `vivant` に登録します。出力された `sha256:` と小文字16進数64桁を `imageDigest` に指定します。ビルド・登録権限と実行時の取得権限は分けます。
3. [シングルテナントのWebアプリを登録](https://learn.microsoft.com/en-us/azure/container-apps/authentication-entra)し、出力 `loginRedirectUri` を登録します。`loginClientId` はこのアプリ用です。セキュアパラメーター `loginClientSecret` は配備時のみ環境変数 `VIVANT_LOGIN_CLIENT_SECRET` から渡します。秘密値は安全な入力経路から渡し、リポジトリ、コマンド履歴、出力に残しません。`operatorObjectId` は試用者本人のオブジェクトID、`allowedIPv4` は試用者の送信元IPv4を1件、CIDRなしで指定します。
4. 初回は `modelProfile` と `hayatoBinding` は両方とも既定の `{}` を使います。最小レプリカが0なので、最初のアクセスまで起動しない場合があります。リビジョン、DB専用ロール、名前解決、[組み込み認証](https://learn.microsoft.com/en-us/azure/container-apps/authentication)の有効化、テナント・試用者制限、外部アクセスが無効であることを確認します。[アプリ](../server/azure.ts)は認証済み利用者ID、Hostと更新リクエストのOriginも照合します。DB接続は[マネージドID](https://learn.microsoft.com/en-us/azure/container-apps/managed-identity)と証明書検証付きTLSを使い、接続失敗時は起動を中止します。

初回同期は `application` と `access` の `azd provision` 後に [postprovision](../scripts/deployment/start-knowledge-sync.ps1) が実行します。配備担当には対象のアプリとJobの参照、Jobの開始と実行結果の参照権限が必要です。本体が0台でも同期ジョブが本体と同じロックで台帳のテーブルと初期行を準備します。初期化を確認できないときは索引を変更しません。別の同期が実行中の場合は最長60秒待ってから処理を打ち切ります。ARMのみの配備では次の定期同期で初期化します。業務の定期起動設定 `scheduledJobMinutes` は知識同期に影響しません。

### 3. 試用者だけに公開する　`phase=access`

同じ構成で外部HTTPSを有効にし、出力 `appUrl` を確認します。指定IP以外、未ログイン、別ユーザーのアクセスで台帳が取得できないことを確認します。非公開段階の内部ホスト名はアプリに登録した公開ホスト名と異なるため、ブラウザ認証試験はこの段階で実施します。試用者のサインイン、初期名簿と空の業務一覧、会話スレッドの作成と再起動後の復元を順番に確認します。試用中止時は同じパラメーターで `application` に戻して外部アクセスの停止を確認します。

**更新時は停止時間を取ります。** [リビジョン切り替え時](https://learn.microsoft.com/en-us/azure/container-apps/revisions#zero-downtime-deployment)の二重実行を避けるため、[台帳](../server/ledger.ts)は実行管理用のセッションロックを取得します。処理を終え、新しいリクエストを止め、旧リビジョンのレプリカ数が0になり、ロック解放を確認してから新しいイメージを起動します。単一レプリカで数千体の処理性能は検証できません。

### 4. AI社員と外部モデルを接続する　同じ `phase=access` を更新

1. [初回登録とEntra照合](hosted.md)に従い、専用プロジェクトの登録名・版・イメージ・Entra Agent IDを確認します。ハヤトは `hayatoBinding`、専門担当4人・品質管理担当2人・経営ボード5人は `specialistBindings` に照合済みの結果を指定します。ハヤト1人から接続を試せます。業務開始の審議には専門担当4人、経営ボード5人、[品質確認計画](../docs/board.md#通常実行と試行に共通の品質確認)に応じた担当と試行専任の担当が必要です。
2. 本体と定期ジョブが共用するマネージドIDに、対象のHosted Agentを読み取る権限と、Microsoft Graphのアプリケーション権限 `AgentIdentity.Read.All` を用意します。Graphの権限には管理者の同意が必要です。配備スクリプトとBicepはこの権限を付与しません。[照合する項目と必要な権限](hosted.md#4-本体の実行権限を確認する)を確認します。
3. 委託業務の担当と試行専任の担当は `workerBindings` にまとめます。試行前に業務と職務の組み合わせごとに試行専任の担当を用意します。配置の承認後は、台帳に登録された本人のIDで個別配備を済ませてから通常実行を始めます。試作では委託・試行の合計で128人、環境変数のJSONはUTF-8で120 KiBまでです。配置や定義変更の反映には[個別の再照合](hosted.md#配置や版を変更するとき)が必要です。
4. APIM経由では[購読キーと接続先](#gateway)を設定します。Foundry直結では本体の `appPrincipalId` に承認済みモデルへの権限と通信経路を用意します。外部リソースへの権限付与はこのBicepの対象外です。
5. 各AI社員は本体に推論を依頼します。本体からAI社員にモデルのキーやDB接続情報を渡しません。通話の音声はブラウザとLiveの間を流れます。
6. 上記の更新手順で外部モデル設定と社員別の登録情報を同時に設定します。アプリのマネージドIDには照合対象の各エージェントに限定してFoundry Agent Consumerを付与します。起動時に社員ID・版・専用プロジェクトを照合し、異なる対応関係を拒否します。再度空の設定を渡しても、増分配備で以前のロール割り当てや社員の登録は取り消されません。
7. 本人確認とテキスト・音声の引き継ぎを試し、[停止試験](hosted.md)と、放置後に本体が0台になることを確認します。初回起動時間、処理ごとの起動・停止時間、料金の反映は実環境で計測します。

<a id="gateway"></a>

#### APIMの購読キーで接続する

1. `.local/<環境名>/params.local.json` の `gatewayOrigin` に、信頼するHTTPSオリジンを英小文字で指定します。例は `https://gateway.example.invalid` です。ポート・パス・末尾のスラッシュ・クエリは指定しません。この値が `VIVANT_MODEL_GATEWAY_ORIGIN` として本体と有効な定期ジョブに渡り、画面の初期値とサーバー側の購読キーの送信先になります。ゲートウェイだけを使う場合、`modelProfile` は `{}` のままにできます。`hayatoBinding` と `specialistBindings` の本人照合は従来通りです。
2. 配備時のプロセスに `VIVANT_APIM_KEY_MAIN` を安全な入力経路から渡します。キーは配備用JSON、コマンド履歴、出力に残しません。Bicepが本体と有効な定期ジョブのシークレットに登録して環境変数で参照させます。サインイン用シークレットは本体だけが使います。
3. [モデルごとの接続設定](../docs/plugin-auth.md#apim)で「API Management（APIM）」を選びます。Azure Container Appsでは「購読キー（サーバー設定名）」に `VIVANT_APIM_KEY_MAIN` を指定します。画面の「ゲートウェイURL」は編集できますが、サーバー側のキーを使う場合は `gatewayOrigin` と完全に一致させます。操作ごとのPOST先を確かめてから、必要に応じて「接続確認」を押します。試験用の入力で実際のAPIを呼び出すため、料金が発生する場合があります。接続定義の登録と利用許可は別途行います。共有購読ではゲートウェイ上の監査単位も購読になります。
4. キーの更新時は新しい値で再配備し、[既存リビジョンの再起動](https://learn.microsoft.com/azure/container-apps/manage-secrets)または新リビジョンの起動と、次のジョブでの疎通を確認してから古いキーを無効にします。接続を解除する時は対象業務を停止し、`gatewayOrigin` を空にして再配備します。

#### 既存のFoundryに直接接続する

ローカルの接続設定は `.local/<環境名>/secrets/ai.json` に置きます。`AZURE_ENV_NAME` のローカル既定値は `dev` です。

PowerShell で対象の `AZURE_ENV_NAME` を指定してから [変換スクリプト](../scripts/azure-profile.mjs) を実行します。

```powershell
node scripts/azure-profile.mjs --json > ".local/$env:AZURE_ENV_NAME/generated/model-profile.json"
```

送信先、モデル、共有範囲を確認し、生成した JSON を `params.local.json` の `modelProfile` に設定します。照合済みの `hayatoBinding` なども同時に指定します。元の `ai.json` を Bicep に渡さないでください。Bicep は承認した設定を本体の `VIVANT_MODEL_PROFILE` に渡します。外部の Foundry へのモデル配備や権限付与は別途行います。

既存の共有リソースで **Azure Speech** を使うときだけ、`modelProfile` の直下に `"speech": true` を加えます。使わないときは項目を省略します。`false`、`null`、文字列、個別のURLやキーは指定できません。接続先は `text.resource` と同じリソースです。ハヤトのリアルタイム音声会話には引き続き `voice` の接続を使います。

`modelProfile` には次の3種類の配備IDの配列も指定できます。未使用の項目は省略してください。空配列、一覧内・一覧間の重複、用途が異なるIDは受け付けません。

| 項目 | 指定例 | 用途 |
|---|---|---|
| `executionModels` | `["gpt-6-luna", "gpt-6.1-sol", "gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.3-astra"]` | 業務の工程・品質担当ごとに選定を許可したテキストモデル |
| `assetModels` | `["text-embedding-3-small", "gpt-image-2.5-flare"]` | 埋め込み・画像生成用に利用を許可したモデル。テキスト処理の選定対象には含めません。 |
| `unavailableModels` | `["gpt-6.1-astra"]` | 利用不可として表示するモデル。既定のテキストモデルは指定できません。 |

例のIDは利用可否を示すものではありません。対象のFoundryで利用可能な配備と社内の許可を確認します。参照専用のカタログにだけ載っているモデルは、これらの一覧に含められません。

`executionModels` を指定するときは、同じFoundryの `decision` に配備ID `decision-1-1` を指定します。Microsoft Decision-1.1に業務要件、担当の指示、負荷や品質の情報を渡してモデルと推論強度を選ぶためです。[業務開始・日次の審議](../docs/board.md#工程と品質担当ごとのモデル選定)には `organization.sol` の許可も必要です。`executionModels` を省略すると従来の単一モデル構成を利用できます。すでに承認した実行計画のモデルが利用できなくなった場合は、その業務を止めて設定と再審議の必要性を確認します。

<a id="azure-schedule"></a>

### 本体が0台の間も予定を確認する

`scheduledJobMinutes` は [Container Apps Job](https://learn.microsoft.com/azure/container-apps/jobs) が予定を確認する間隔です。各業務の頻度・時刻・タイムゾーンはVIVANTで承認し、PostgreSQLの台帳に保存します。Azureの配備・時刻精度・停止復旧はまだ実測していません。

| 値 | 挙動 |
|---|---|
| 未指定または `0` | 自動起動を無効にします。増分配備で古いスケジュールが残らないよう、Jobを手動起動に設定し、実行内容をNodeのバージョン表示だけに戻します。 |
| `1`、`5`、`10`、`15`、`30` | `application` または `access` で指定した分間隔のUTC cronを設定します。毎分なら1日1,440回、5分間隔なら288回です。予定がない場合やロックを取得できない場合にも起動コストがかかります。 |

1. 初回は `0` のまま手動で業務の完了を確認します。承認した予定と許容できる遅延を確認し、`.local/<環境名>/params.local.json` の間隔を変更して再配備します。開始時刻には次の確認までの時間とコールドスタート、先行処理の待ち時間が加わります。
2. ブラウザを閉じ、本体のレプリカが0台になった後に、Jobの実行履歴と台帳の予定時刻・実行ID・成果物を照合します。Jobは `node server/main.ts --scheduled` で同じ業務処理を1回起動し、期限が来た仕事を処理して終了します。Web用レプリカの起動や認証例外の追加は不要です。
3. 本体または別のJobが台帳のロックを持つ間、後続のJobは仕事を取得せずに正常終了します。通常の本体は起動時と稼働中の60秒ごとに確認します。逆にJobの処理中は新たに起動した本体もロックを取得できず、画面の利用が待たされることがあります。
4. Jobのレプリカごとの上限は24時間で、自動リトライは0回です。次回の起動時に確定済み工程と進捗を照合します。外部への送信結果が不明な処理は自動再送を保留するため、台帳と外部の実行履歴を確認します。
5. 定期起動を止めるときは、現在の `application` または `access` で `scheduledJobMinutes` を `0` にして再配備し、トリガーが手動になったことと実行中のJobの終了を確認します。`foundation` へ戻すだけでは作成済みのJobは更新されません。業務自体の予定を止めるときはVIVANTで停止します。

### 待機料金を抑える仕組み

本体はHTTPアクセスで起動します。画面が非表示、または操作が60秒間ないときは不要な定期取得を止めます。処理や通話中は必要な通信を続けます。最小0台でも、最後の通信から縮退するまでは料金を見込みます。

[共通のセッション管理](../server/hostedSessions.ts)は処理ごとに独立したIDを発行し、開始前にPostgreSQLに記録します。正常終了・中断・復帰不能な通信エラーのいずれも直ちに `POST …/sessions/{id}:stop` を要求します。応答の返却を待たせずに停止結果を確認し、未確認分のみ再試行します。プロセスが強制終了した場合も、次回起動時に保存済みIDを照合します。処理本体の自動再送はしません。停止APIが届かない場合に備え、登録時に無操作時の自動休止を120秒に指定します。社員登録・会話の記憶・Live通話は独立して維持します。

### 長い業務の実行と停止

業務全体、工程、連絡官、各専門担当には経過時間で打ち切る設定を置きません。1件の業務が複数の推論にまたがっても、残り時間を次の担当から差し引きません。回数・入力サイズ・職務の権限確認は各工程に残します。

| 対象 | 方針 |
|---|---|
| [モデルへの1回の依頼](../server/model.ts) | 通常・推論指定ともに28分以内。無応答時に通信を終了。新しい推論には改めて同じ上限を適用 |
| [Foundryの無操作休止](https://learn.microsoft.com/en-us/azure/foundry/agents/concepts/hosted-agents) | 120秒。VIVANTが異常終了し停止を要求できなかった場合の備え |
| 利用者による中止・障害・サーバー終了 | 対象の依頼を中断し、実行環境の停止要求を独立して送る。他の実行には影響させない |

[Microsoftの推奨](https://learn.microsoft.com/en-us/azure/foundry/foundry-models/quotas-limits#setting-client-side-timeout)では非ストリーミングの応答に最大29分かかる場合があるため、その手前にクライアントの上限を置きます。モデル通信専用のHTTP設定を使い、Nodeの既定の待ち時間が先に働くことを避けます。認証、接続確立、状態確認、外部資料の取得、停止APIにはそれぞれの通信障害を検知する設定があります。

**長い処理の受付**　[Container Appsの標準HTTP入口](https://learn.microsoft.com/en-us/azure/container-apps/ingress-overview)には240秒のリクエスト制限があります。テキスト相談、設計、命名、業務実行は `Prefer: respond-async` で送信し、10秒を超えたらAPIが202と受付番号を返します。画面は `/api/command/status` で同じ番号を確認します。経営ボードへの審議依頼も同じ受付方式です。受付後に画面を閉じてもAPIは処理を続け、画面を開いたときは台帳の進捗を表示します。中止は `/api/command/cancel` で対象の番号だけを指定します。業務実行と同時に相談している場合は別々に中止できます。進行中の処理を自動再送しません。

**通話中の相談**　音声はWebRTCで流れ、裏側の相談の進捗と回答はNDJSONで受け取ります。通話終了・切断で対象の相談を破棄し、古い回答の転送を防ぎます。進捗用の空行は追加の推論を発生させません。

**配備後の検証点**　[Hosted AgentのWebSocket](https://learn.microsoft.com/en-us/azure/foundry/agents/how-to/build-voice-agent#maximum-connection-duration)は1接続あたり約30分、PingとPongを含め無通信が5分続くと切断されます。120秒を超えてモデルを待つ間の休止判定、通話中の長いHTTP応答、複数の推論が1接続の寿命を超える場合の挙動を実機で確認します。一時切断は同一セッションと同じSDKタスクに再接続し、未確認の応答だけを通番と内容で照合します。再接続に失敗した場合やプロセスを失った場合は中断し、モデルやツールを自動で再実行しません。

受付は単一レプリカで実行し、受付と完了の記録をPostgreSQLに残します。定期業務の再開条件は[定期実行](#azure-schedule)を参照してください。試験中は進捗の確認を続け、実行中のリビジョン更新を避けてください。
