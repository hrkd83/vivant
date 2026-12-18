# Vivant本部のAI社員を専用Foundryに登録する

[配備スクリプト](../scripts/hosted-deploy.ts)を社員ごとに実行し、Hosted AgentとEntra Agent IDを1人ずつ照合します。引数なしでは入力内容の検証と配備計画の表示だけを行います。Azure CLIを呼び出さず、ネットワークにも接続しません。この手順のAzure操作は、実際に配備する段階で行います。

| 社員の初期名 | 職務 | 入力JSONの `role` | 照合結果を渡すBicepパラメーター |
|---|---|---|---|
| AIハヤト | 連絡官 | 項目を省略 | `hayatoBinding` |
| AIアヤ | 業務デザイナー | `業務デザイナー` | `specialistBindings` の1要素 |
| AIツカサ | 組織デザイナー | `組織デザイナー` | `specialistBindings` の1要素 |
| AIツナグ | 接続設計担当 | `接続設計担当` | `specialistBindings` の1要素 |
| AIレイ | 分析担当 | `分析担当` | `specialistBindings` の1要素 |
| AIシオリ | ファクトチェッカー | `ファクトチェッカー` | `specialistBindings` の1要素 |
| AIリツ | 独立レビュー担当 | `独立レビュー担当` | `specialistBindings` の1要素 |
| AIアキラ | CEO・経営方針 | `CEO` | `specialistBindings` の1要素 |
| AIユイ | CAIO・AI人材と組織 | `CAIO` | `specialistBindings` の1要素 |
| AIレン | CTO・技術と資産 | `CTO` | `specialistBindings` の1要素 |
| AIカナメ | CFO・費用と投資対効果 | `CFO` | `specialistBindings` の1要素 |
| AIシン | CRO・リスク管理 | `CRO` | `specialistBindings` の1要素 |

本部12人が対象です。[初期名と職務](../server/headquarters.ts)はVivant本体で管理します。委託チームに同名の職務がある場合も、必ず「Vivant本部」の社員IDを使います。配備スクリプトは台帳を読みません。本体への接続時に対象社員の職務と定義の版を照合します。

## 事前準備

- Azureに接続できる作業端末にNode.js 24.12以降とAzure CLI 2.80以降を用意します。専用プロジェクトは非公開なので、端末にはVNet内の名前解決と通信経路が必要です。Azure CLIの現在のサブスクリプションとテナントを[Bicepの対象](README.md)と合わせます。
- 登録担当には対象プロジェクトのFoundry Project Manager相当の権限と、対象プロジェクト・レジストリのARM情報を参照できる権限が必要です。イメージを送信する担当には対象レジストリのAcrPushが必要です。FoundryプロジェクトのマネージドIDには[Bicep](modules/container-apps/runtime.bicep)でAcrPullを付与します。[必要な権限](https://learn.microsoft.com/en-us/azure/foundry/agents/concepts/hosted-agent-permissions)
- [Dockerfile](../Dockerfile)の `hayato` ステージをLinux amd64でビルドし、専用ACRの `hayato` リポジトリに登録してマニフェストのダイジェストを控えます。本部の12人には同じイメージを指定します。Vivant本体は `vivant` を使います。
- [DB初期設定](postgres.md)後に `modelProfile` と `hayatoBinding` を `{}`、`specialistBindings` を `[]` にして `phase=application` でVivantを準備します。初回起動時に発行されたAzure側の社員IDを使います。試作用のローカル台帳とは異なるIDです。
- 最初に[試用者のみにアクセスを許可する手順](README.md)まで実施した場合は、モデル未接続のまま「作戦室 → AI社員名簿 → 本部の各社員」で社員ID、登録予定名、定義の版、Entra連携状態を確認できます。画面への初回アクセスで休止中のアプリが起動します。
- すでに台帳が初期化され、テーブルに対する参照権限がある場合は次の読取専用SQLでも確認できます。対象職務ごとに1件で、社員IDと登録予定名が全員異なることを確認してください。

```sql
SELECT e.id AS "employeeId", e.name, NULLIF(e.role, 'AIハヤト') AS role,
       h.agent_name, d.revision,
       e.entra_tenant_id, e.entra_object_id
FROM vivant.vivant_ai_employees e
JOIN vivant.vivant_hosted_agents h ON h.employee_id = e.id
JOIN LATERAL (
  SELECT revision, definition FROM vivant.vivant_agent_definitions
  WHERE employee_id = e.id ORDER BY revision DESC LIMIT 1
) d ON true
WHERE e.scope = 'platform' AND e.status = 'active'
  AND d.definition->>'role' = e.role
  AND ((e.role = 'AIハヤト' AND d.definition->>'profile' = 'liaison')
    OR (e.role IN ('業務デザイナー','組織デザイナー','接続設計担当','分析担当')
      AND d.definition->>'profile' = 'specialist')
    OR (e.role IN ('ファクトチェッカー','独立レビュー担当')
      AND d.definition->>'profile' = 'quality')
    OR (e.role IN ('CEO','CAIO','CTO','CFO','CRO')
      AND d.definition->>'profile' = 'board'))
ORDER BY e.role;
```

## 1. 端末上で計画を確認する

入力JSONを1人1ファイルで `.local/<環境名>/generated/` に保存し、対象ファイルを `TARGET_FILE` に指定します。下記はハヤトの架空の例です。`endpoint` はBicepの出力 `projectEndpoint` を使います。対象はVivantの専用プロジェクトです。推論用の既存Foundryには登録しません。キーやトークンは入力しないでください。

```json
{
  "employeeId": "11111111-1111-4111-b111-111111111111",
  "revision": 1,
  "endpoint": "https://fd-dev-vivant-abcdefghijklm.services.ai.azure.com/api/projects/prj-dev-vivant",
  "tenantId": "22222222-2222-4222-b222-222222222222",
  "subscriptionId": "33333333-3333-4333-b333-333333333333",
  "imageDigest": "sha256:9999999999999999999999999999999999999999999999999999999999999999"
}
```

専門担当・品質管理担当・経営ボードの入力には `role` を追加します。例えば業務デザイナーなら `"role": "業務デザイナー"`、AIカナメなら `"role": "CFO"` を指定し、`employeeId` と `revision` は各社員本人の値を使います。ハヤトの入力では `role` を省略します。`null` や表示名は指定できません。

```sh
node scripts/hosted-deploy.ts < "$TARGET_FILE"
```

出力の `name` とDBの `agent_name`、対象のテナント、プロジェクト、レジストリ、イメージの版と社員IDを照合します。専門担当・品質管理担当・経営ボードでは出力の `role` と定義の環境変数 `VIVANT_SPECIALIST_ROLE` がその社員の職務に一致することも確認します。社員ごとに計画の `planHash` を以降の `PLAN_HASH` に指定します。入力や配備内容が変わると確認値も変わります。計画の表示だけではクラウド上の実在、権限や料金は確認できません。

## 2. 配備時に初回の版を登録する

**この手順からAzureに接続します。** すでに台帳にEntra IDがある場合は、次の照合だけを行ってください。

```sh
node scripts/hosted-deploy.ts --apply "$PLAN_HASH" < "$TARGET_FILE"
```

[Foundry REST API](https://learn.microsoft.com/en-us/azure/foundry/agents/how-to/deploy-hosted-agent?pivots=rest)で既存の登録を検索し、見つからない場合だけ新規作成します。新規作成で版1が同時に作られます。既存の版に差があれば停止します。版の追加、変更、削除、権限付与は行いません。作成要求の結果が不明なときは再送せず、Foundry上で登録状況を確認してから次の読取専用照合を行います。

同じ作業端末では社員IDごとに一時ディレクトリで配備を排他制御します。複数の端末や別の配備ツールからの同時実行は防げないため、同じ社員を並行して配備しないでください。強制終了で `vivant-<登録名>.lock` が一時フォルダに残った場合は、配備処理の終了とクラウド側の登録状況を先に確認してください。

[社員共通の登録テンプレート](../scripts/hosted-template.ts)で[最小サイズ](https://learn.microsoft.com/en-us/azure/foundry/agents/concepts/hosted-agents#sandbox-sizes)の0.25 vCPU・0.5 GiBを指定します。このサイズでは変換後のイメージが2 GiB以内である必要があります。全員と `invocations_ws` 2.0.0 で通信します。Vivant本体の[セッション管理](../server/hostedSessions.ts)は処理終了時に[セッション停止](https://learn.microsoft.com/en-us/azure/foundry/agents/how-to/manage-hosted-sessions)を要求します。停止要求が届かなかった場合に備え、Foundryが無操作と判定した状態が120秒続いた場合の休止を設定します。各処理の実行時間上限とは別の設定です。実際に計算環境が解放されるまでの時間が課金対象です。

## 3. Entra登録を照合する

[Foundryが自動発行するAgent ID](https://learn.microsoft.com/en-us/entra/agent-id/integrate-microsoft-foundry-agent)を照合します。`--apply` の `pending-verification` 出力はまだVivant本体に渡しません。

**Microsoft Graphを利用できる場合**　[agentIdentityの取得](https://learn.microsoft.com/en-us/graph/api/agentidentity-get?view=graph-rest-1.0)に必要な `AgentIdentity.Read.All` 等を持つ配備担当が実行します。Graphには対象IDが有効なことを確認するGETのみを送ります。Vivant本体へのディレクトリ参照権限は不要です。

```sh
node scripts/hosted-deploy.ts --verify "$PLAN_HASH" graph < "$TARGET_FILE"
```

**手動で照合する場合**　対象テナントの[Entra管理センターでエージェントID一覧](https://learn.microsoft.com/en-us/entra/agent-id/agent-lists)を開き、対象が有効であることとオブジェクトIDを確認します。管理画面から取得したオブジェクトIDを `ENTRA_OBJECT_ID` に指定します。プロジェクトのIDやブループリントのIDは使いません。このモードでのEntra確認は担当者が行います。

```sh
node scripts/hosted-deploy.ts --verify "$PLAN_HASH" "$ENTRA_OBJECT_ID" < "$TARGET_FILE"
```

両モードともARMとFoundryは読み取り専用です。Foundryの有効版、定義、通信方式、RBACと `instance_identity.principal_id` を再確認します。照合後のJSONを社員ごとに保存します。既存の社員との対応が異なる場合は作業を中断します。

- ハヤトの確認結果は従来どおり8項目のオブジェクトです。このままBicepの `hayatoBinding` に指定します。
- 専門担当・品質管理担当・経営ボードの確認結果には同じ8項目に加えて `role` があります。照合した社員のオブジェクトを最大11人分並べたJSON配列を `specialistBindings` に指定します。ハヤトだけで接続試験する場合は `[]` を指定します。追加する場合は、既に接続している全社員の確認結果も含めます。業務開始の決議を行う前に専門担当4人・品質管理担当2人・経営ボード5人の全員の登録と照合を済ませます。
- 全員の `endpoint`、`tenantId`、`imageDigest` が同一で、`employeeId`、`name`、`objectId` と職務が社員ごとに異なることを確認します。ここでの `name` は社員IDに基づくFoundry登録名です。

## 4. 本体からの動作を確かめる

1. 既存の推論用Foundryに対する権限は推論を中継する本体のマネージドID（`appPrincipalId`）へ別に付与します。
2. `hayatoBinding` と `modelProfile`、対象の `specialistBindings` を同時に設定し、[本体の更新手順](README.md)に従います。[Bicep](modules/container-apps/app.bicep)がVivant本体のマネージドIDに[社員別のエンドポイント](https://learn.microsoft.com/en-us/azure/foundry/agents/how-to/configure-agent?tabs=rest)のFoundry Agent Consumerを割り当てます。起動後に先ほどのSQLで社員ID、Entra IDとの対応を1人ずつ再確認します。
3. 試用者の画面でハヤトとテキスト、音声の順に会話し、再読み込み後に両方の内容を確認します。業務設計・組織設計や専門相談を依頼し、担当した社員の登録名がFoundryの実行先と一致することを確認します。事実照合が必要な業務を試行し、AIシオリとAIリツの社員IDが作成者と異なり、2人の実行先とセッションが別々であることを確認します。純粋な創作で事実照合の省略が承認された場合も、AIリツのレビューは必ず実施します。経営ボードは業務開始の決議で、各役職の社員IDと実行先が個別に一致すること、全員の承認が揃うまで業務を実行できないことを確認します。処理の終了と中断をそれぞれ試し、ハヤトの実行環境の停止確認済み件数（起動後の累計）と未確認件数を確認します。社員ごとにVivantの `vivant.vivant_hosted_sessions` に未処理の停止が残っていないことと、Foundryでもセッションが停止したことを確認します。停止失敗時は権限・接続経路を調べてから再試験します。アプリの停止だけでは他の基盤費用は止まりません。
