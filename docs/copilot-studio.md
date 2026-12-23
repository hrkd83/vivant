# Copilot Studio のエージェントを VIVANT から呼び出す

**任意の外部接続で、既定は無効です。** Copilot Studio を使わない企業では、関連する配備パラメーターをすべて省略します。専用の画面も呼び出し API も有効になりません。Copilot Studio 用のアプリ登録、権限やライセンスを追加する必要はありません。Foundry の担当登録や Foundry IQ の接続は独立しています。

**管理者が Azure の配備設定で接続先と方式を登録し、利用者は画面で選択します。** 画面から公開先の追加や権限変更はできません。連携を止める場合は登録配列を空にして再配備し、専用 Job がある場合は別途停止します。

Azure 版の「外部接続」→「Copilot Studio」で、登録した依頼先と実行方法を選ぶ。送信するのは入力欄の依頼文だけ。既存の会話や添付資料を自動送信しない。回答は画面にテキストで表示する。依頼先のツールがデータを更新する場合があるため、送信前に対象、権限、依頼内容を確認する。

## 誰の権限で動かすか

**Entra Agent ID は呼び出し先の識別に使う。** 呼び出す側には次のいずれかの権限が必要になる。VIVANT は登録先ごとに方式を固定し、本人認証が失敗しても自動でサービス権限に切り替えない。

| 設定 | 本人の権限 `delegated` | サービスの権限 `s2s` |
| --- | --- | --- |
| 呼び出す主体 | VIVANT にログインした本人 | Azure のユーザー割り当てマネージド ID |
| 対応する実行基盤 | Standard または Microsoft Copilot harness | S2S が提供される Microsoft Copilot harness |
| Copilot Studio の本人認証設定 | 統合認証または Entra ID による手動認証 | 「認証なし」 |
| Power Platform API の `CopilotStudio.Copilots.Invoke` | 委任されたアクセス許可 | アプリケーションのアクセス許可、管理者の同意が必要 |
| 共有先 | 対象の利用者 | 呼び出すマネージド ID |
| 実行方法 | 画面で本人が認証して送信 | 画面から明示的に送信、または専用の Azure ジョブ |

S2S の「認証なし」は、エージェントが利用者に追加の本人認証を求めない設定を指す。SDK からの接続には引き続きアプリ認証が必要。接続文字列の `/authenticated/` は変更しない。ほかの公開チャネルで匿名利用が可能にならないか、公開範囲やデータポリシーも確認する。本人認証が必要な既存の公開先を無理に変更せず、必要なら専用の公開先を分ける。S2S のツールは共有アカウントで実行されるため、業務操作とデータの範囲を絞る。

**課金は Copilot Studio 側で発生し得る。** VIVANT では外部の利用量や金額を計測・推定しない。接続試験の前に、対象環境のライセンス、課金設定、上限を管理者が確認する。

## 管理者が登録前に確認すること

1. 同じ Entra テナント内の公開済みエージェントを使う。Copilot Studio の「設定」→「詳細」→「メタデータ」で **Entra Agent ID** 表示を確認する。旧式のアプリ登録しか表示されない場合は、移行後に登録する。Microsoft Copilot harness では初回公開時に ID が発行される。
2. 同じエージェントの「チャネル」→「アプリ」から Microsoft 365 Agents SDK 用の接続文字列をコピーする。Entra の対応するエージェント ID のオブジェクト ID とアプリケーション ID、公開先 URL、実行基盤、本人認証設定を照合する。**Graph だけでは、その URL がどのエージェントのものか、現在どの実行基盤・認証設定で公開されているかは判定できない。** 公開先の移行、差し替え、再作成の際も照合し直す。
3. VIVANT のマネージド ID に Microsoft Graph のアプリケーション権限 `AgentIdentity.Read.All` を割り当て、管理者の同意を確認する。実行ごとに Graph の `/v1.0/servicePrincipals/{objectId}/microsoft.graph.agentIdentity` で、登録した `id`、`appId`、有効状態、Microsoft Copilot Studio のブループリント ID を照合する。必須項目が欠ける、別のブループリントである、無効になっている、または Graph が応答しない場合は依頼を送らない。
4. 本人による実行には、単一テナントの SPA アプリ登録を用意する。SPA 用リダイレクト URI に `https://<Container App FQDN>/copilot-auth.html` を登録し、表の委任権限を付与して同意を得る。MSAL がポップアップで Power Platform 用のアクセストークンを取得する。サーバーは署名、有効期限、発行元、対象 API、テナント、SPA のアプリ ID、権限、VIVANT のログイン本人のオブジェクト ID を照合する。
5. 無人実行には、表のアプリケーション権限をマネージド ID に割り当て、対象エージェントをその ID に共有する。共有画面を開き直して割り当てを確認する。S2S が提供されていない、マネージド ID を共有先にできない、必要な権限を付与できない環境では登録しない。サーバーは自分の ID に発行された Power Platform 用のアプリトークンだけを使用する。
6. 公開先から参照するコネクタやツールの権限も別途確認する。Microsoft の資料では、エージェント ID のコネクタ権限に基づく条件付きアクセスの実行時適用は Teams チャネルに限定されている。SDK 接続では Power Platform 側の接続・データポリシーと共有設定も確認する。

## 配備設定

呼び出し先を登録する場合は、次の2つをAzureの配備パラメーターに指定する。信頼する値は管理者が公式情報と照合して固定する。依頼文、受信トークン、未確認のエージェントから値を転記しない。

| 配備パラメーター | 実行環境の変数 | 確認先 |
| --- | --- | --- |
| `copilotStudioBlueprintId` | `VIVANT_COPILOT_STUDIO_BLUEPRINT_ID` | [Microsoft が公開する Copilot Studio のブループリント ID](https://learn.microsoft.com/en-us/microsoft-copilot-studio/admin-use-entra-agent-identities) |
| `powerPlatformAppId` | `VIVANT_POWER_PLATFORM_APP_ID` | Entra 管理センターで Microsoft 発行の Power Platform API のアプリケーション ID を確認する。リソース URI は `https://api.powerplatform.com`。SPA や VIVANT のマネージド ID は指定しない。 |

Bicep の `copilotStudioBindings` に公開先の配列を設定する。本人権限の項目を含む場合は `copilotStudioClientId` に上記 SPA のクライアント ID を指定する。実行環境ではそれぞれ `VIVANT_COPILOT_STUDIO_BINDINGS`（JSON 文字列）と `VIVANT_COPILOT_STUDIO_CLIENT_ID` に対応する。公開先と実行方法の組は64件まで登録できる。未設定または空配列なら接続先は表示されない。以下は架空の値を使った配列の例。実環境の値やアクセストークンをリポジトリに保存しない。

```json
[
  {
    "id": "inquiry",
    "name": "規程の照会",
    "mode": "delegated",
    "objectId": "00000000-0000-4000-8000-000000000001",
    "appId": "00000000-0000-4000-8000-000000000002",
    "connectionUrl": "https://example.00.environment.api.powerplatform.com/copilotstudio/dataverse-backed/authenticated/bots/sample_policy/conversations?api-version=2022-03-01-preview",
    "harness": "standard",
    "authentication": "entra"
  },
  {
    "id": "daily",
    "name": "日次確認",
    "mode": "s2s",
    "objectId": "00000000-0000-4000-8000-000000000003",
    "appId": "00000000-0000-4000-8000-000000000004",
    "connectionUrl": "https://example.00.environment.api.powerplatform.com/copilotstudio/dataverse-backed/authenticated/bots/sample_daily/conversations?api-version=2022-03-01-preview",
    "harness": "copilot",
    "authentication": "none"
  }
]
```

- `id` は VIVANT 内の選択用の名前。英数字から始まる英数字、ハイフン、下線で最大64文字。画面の表示名 `name` は80文字まで。登録は最大64件で、同じ ID は使い回さない。
- `objectId` と `appId` は呼び出し先のエージェント ID の値。SPA、マネージド ID、ブループリントの値を代用しない。
- Microsoft 公開クラウドの Power Platform 環境の HTTPS 接続文字列のみ利用できる。別ホスト、別形式、リダイレクトは許可しない。発行された URL が対応外なら、書き換えて使用しない。
- 同じ接続先に両方式を登録するときは別の `id` を割り当てる。実際に利用できる方式は公開先の認証設定で決まる。方式ごとに異なる本人認証設定が必要なので、通常は例のように公開先を分ける。
- Web アプリは既存の Azure 設定 `VIVANT_RUNTIME=azure`、`VIVANT_TENANT_ID`、`VIVANT_OPERATOR_ID`、`AZURE_CLIENT_ID` と Container Apps のサインインを使用する。Power Platform への最終的なアクセス可否は公開先が判定する。署名や必要な権限を読み取れない形式のトークンは使用しない。

## Azure ジョブからの無人実行

Azure Container Apps Job で VIVANT のサーバーイメージを使い、コマンドを `node`、引数を `server/copilotStudioJob.ts` にする。Web アプリの定期処理とは独立した起動方法であり、既存の定期処理から自動的には呼び出されない。

1. ジョブに呼び出し用マネージド ID を割り当てる。ジョブ用に ID を分ける場合、その ID にも Graph と Power Platform の権限と共有が必要になる。
2. `VIVANT_RUNTIME=azure`、`VIVANT_TENANT_ID`、`AZURE_CLIENT_ID`、`VIVANT_COPILOT_STUDIO_BLUEPRINT_ID`、`VIVANT_POWER_PLATFORM_APP_ID`、`VIVANT_COPILOT_STUDIO_BINDINGS` を設定する。ジョブの配列には必要な S2S 項目だけを含める。
3. `VIVANT_COPILOT_STUDIO_JOB_ID` に選択用の ID（例では `daily`）、`VIVANT_COPILOT_STUDIO_JOB_TEXT` に依頼文を設定する。機密性のある内容にはシークレット参照を使う。本人用のアクセストークンは不要。
4. 予定時刻、最大実行時間、同時実行数を業務に合わせる。二重実行を避けるため、再試行回数は 0、並列数は 1 を推奨する。ログに残すのは回答受信の成否で、依頼文や回答本文は記録しない。回答を受け取れない場合は非ゼロで終了する。

## 利用前の確認と障害対応

- ローカルの `node --test server/copilotStudio.test.ts server/copilotStudioRoute.test.ts` は模擬トークンと模擬通信を使う。実環境の権限や課金状態は確認しない。
- 本番利用の前に、管理者が承認した読み取り専用の依頼で方式ごとに疎通を確認する。本人の権限なら VIVANT と同じアカウントを選ぶ。サービスの権限なら Copilot Studio 側の実行履歴で呼び出し元を照合する。
- 1件の依頼につき新しい会話を開き、1～8,000文字の依頼を1回だけ送る。回答はテキストのみ、最大40,000文字。追加のサインイン、カード操作、添付、複数ターンが必要な処理には対応しない。
- **回答の受信は業務処理の完了を保証しない。** タイムアウトや画面の切断後も、連携先で処理が続くことがある。VIVANT は自動再送しない。再実行前に Copilot Studio と業務システムの履歴を確認する。権限不足の場合は権限種別、共有先、登録した ID、公開設定を確認する。

## Microsoft の資料

- [実行基盤ごとの対応方式と権限、共有、課金](https://learn.microsoft.com/en-us/microsoft-copilot-studio/agents-experience/integrate-copilot-studio-web-native-apps)
- [Copilot Studio のエージェント ID、旧方式との違い、チャネルごとの適用範囲](https://learn.microsoft.com/en-us/microsoft-copilot-studio/govern-agents-identities-overview)
- [Microsoft Copilot Studio のブループリント ID](https://learn.microsoft.com/en-us/microsoft-copilot-studio/admin-use-entra-agent-identities)
- [Graph でのエージェント ID の取得](https://learn.microsoft.com/en-us/graph/api/agentidentity-get) と [オブジェクト ID とアプリケーション ID の違い](https://learn.microsoft.com/en-us/entra/agent-id/identity-platform/agent-identities)
- [Microsoft 365 Agents SDK の Copilot Studio クライアント](https://github.com/microsoft/Agents-for-js/tree/main/packages/agents-copilotstudio-client)
