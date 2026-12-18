# AIモデルの接続と認証

[外部接続のAIモデル](http://127.0.0.1:4317/#connections)で、取り込んだ候補から利用を許可するモデルを選びます。候補は提供情報です。接続時には自社で利用できる Azure リソースと配備名が必要です。Vivant が Azure にモデルを配備したり、権限を変更したりすることはありません。

## 登録から有効化まで

1. Azure 側で配備済みのモデルとバージョンを確認します。対象リソースから、たとえば `https://example-ai.services.ai.azure.com` または `https://example-ai.openai.azure.com` のような URL を取得します。末尾の `/openai/v1/` は省略できます。
2. 該当モデルの接続にこの URL と Azure での配備名を入力します。配備名は先頭を英数字とする半角英数字・ピリオド・アンダースコア・ハイフンの 1〜64 文字です。Azure Speech、Azure Document Intelligence、Azure Language は配備名が不要です。この3サービスでは `https://example-ai.cognitiveservices.azure.com` も受け付けます。
3. サーバーの認証に使う Microsoft Entra ID または API キーを選び、接続を登録します。既定は Entra ID です。業務情報の送信先と利用する ID を確認して有効化してください。登録だけの接続は実行候補に入りません。変更するときは無効化してから編集し、再度有効化します。

URL にポート番号、ユーザー名、クエリ、プロジェクト名、個別 API のパスは指定できません。社内ゲートウェイ経由の接続設定については[既存の接続設定](connections.md)を参照してください。

## サーバーで使う Microsoft Entra ID

実行環境ごとに下表の ID で推論します。ブラウザーを操作する人と同じ ID とは限りません。対象リソースで必要な推論権限を実行用 ID に付与してください。認証に失敗した場合はその呼び出しを停止します。別の ID やキーによる自動再試行はありません。

| 実行場所 | サーバー側の設定 |
| --- | --- |
| Node.js で直接起動 | `VIVANT_RUNTIME` を未設定にします。サーバーを実行するユーザーが Azure CLI で `az login` し、該当テナントのサブスクリプションを選びます。Vivant は [az account get-access-token](https://learn.microsoft.com/en-us/cli/azure/account?view=azure-cli-latest#az-account-get-access-token) でトークンを取得します。 |
| ローカルコンテナ | `VIVANT_RUNTIME=local-container` のアプリコンテナに `AZURE_TENANT_ID` と `AZURE_CLIENT_ID` を GUID で設定し、下記のどちらかの資格情報を渡します。端末の Azure CLI へのログインはコンテナに引き継がれません。 |
| Azure Container Apps | `VIVANT_RUNTIME=azure` にし、ユーザー割り当てマネージド ID のクライアント ID を `AZURE_CLIENT_ID` に指定します。[Container Apps が発行する ID 用のローカルエンドポイントとヘッダー](https://learn.microsoft.com/en-us/azure/container-apps/managed-identity)を使います。`IDENTITY_ENDPOINT` と `IDENTITY_HEADER` はプラットフォームが設定します。 |

ローカルコンテナでは [Microsoft Entra のクライアント資格情報フロー](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-client-creds-grant-flow)を使用します。認証先は `https://login.microsoftonline.com/<テナントID>/oauth2/v2.0/token` に固定しています。ホスト側で環境変数を設定しただけではアプリに渡りません。コンテナの起動設定で次のいずれかをアプリに渡してください。

- **フェデレーション**　外部の発行者と Entra アプリの信頼関係を設定し、発行者が更新する署名済み JWT を読み取り専用でマウントします。`AZURE_FEDERATED_TOKEN_FILE` にコンテナ内の絶対パスを指定します。Vivant は JWT の発行・更新を行いません。この設定があるときは、ファイルが不正でもクライアントシークレットを使用しません。
- **サービスプリンシパルのシークレット**　`AZURE_CLIENT_SECRET` にシークレットの値を渡します。リポジトリ、画面の接続先、コマンド履歴に値を残さず、実行用の秘密情報として管理してください。

## API キーを利用する場合

サーバーの環境変数に API キーを渡し、接続設定には `VIVANT_MODEL_KEY_EXAMPLE` のように変数名を指定します。`VIVANT_MODEL_KEY_` に続けて大文字の英字、数字、アンダースコアを 1〜64 文字使用できます。この接頭辞が付いた変数はモデル接続用だけに使ってください。

ローカルで暗号化保存を利用できる場合はキーを直接入力する方法もあります。直接入力と環境変数の参照は併用できません。[暗号化用の鍵](../server/pluginSecrets.ts)はデータベースとは別に保管します。鍵の保管場所を失うと保存済みの API キーは復元できません。Azure Container Apps での直接入力には対応していません。

## 用途ごとの送信先

[入力の検証](../server/pluginRoute.ts)と[資格情報の取得](../server/pluginAuth.ts)はサーバーで行います。各用途に応じて同じリソース名のホストと API パスを決めます。Entra ID の認証ヘッダーは `Authorization: Bearer` です。OAuth 2.0 のスコープは表の対象リソースに `/.default` を付けます。

| 用途と公式資料 | 送信先 | Entra ID の対象リソース | API キーの送り方 |
| --- | --- | --- | --- |
| [Responses](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/responses)・[画像生成](https://learn.microsoft.com/azure/ai-services/openai/how-to/dall-e?tabs=gpt-image-1)・[埋め込み](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/embeddings) | 登録ホストの `/openai/v1/` 配下 | `https://ai.azure.com` | `api-key` |
| [GPT-Live のセッション発行](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/gpt-live-webrtc) | `<名前>.openai.azure.com/openai/v1/live/sessions` | `https://cognitiveservices.azure.com` | `Authorization: Bearer` |
| [Microsoft Decision](https://learn.microsoft.com/azure/foundry/foundry-models/how-to/use-foundry-models-microsoft-decision) | `<名前>.services.ai.azure.com/providers/microsoft/v1/systemone` | `https://cognitiveservices.azure.com` | `api-key` |
| [Speech 音声合成・音声認識](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/rest-speech-to-text-short) | [カスタムサブドメイン](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/how-to-configure-azure-ad-auth) `<名前>.cognitiveservices.azure.com` の `/tts/` または `/stt/` 配下 | `https://cognitiveservices.azure.com` | `Ocp-Apim-Subscription-Key` |
| [Document Intelligence Read](https://learn.microsoft.com/en-us/azure/ai-services/document-intelligence/quickstarts/get-started-sdks-rest-api) | `<名前>.cognitiveservices.azure.com/documentintelligence/documentModels/prebuilt-read:analyze` と同一リソースの結果取得先 | `https://cognitiveservices.azure.com` | `Ocp-Apim-Subscription-Key` |
| [Language の重要語句抽出](https://learn.microsoft.com/en-us/rest/api/language/analyze-text/analyze-text/analyze-text?view=rest-language-analyze-text-2024-11-01) | `<名前>.cognitiveservices.azure.com/language/:analyze-text` | `https://cognitiveservices.azure.com` | `Ocp-Apim-Subscription-Key` |

## 確認範囲

`node --test server/pluginAuth.test.ts` は外部通信と CLI をテスト用の応答に置き換えます。9 種類の操作の URL・認証ヘッダー、環境別のトークン取得、資格情報の更新、設定不備・中止時の動作を検査します。個別テナントの権限、配備先の存在、利用枠、実際の音声通話や推論の成否はこのテストでは確認しません。
