# AIモデルの接続と認証

[初期設定](http://127.0.0.1:4317/#setup)または[外部接続の AIモデル](http://127.0.0.1:4317/#connections)で、モデルごとに接続先と認証を設定します。モデルを配備した Foundry を直接使う場合は「Foundry 直接接続」、社内ゲートウェイを通す場合は「API Management（APIM）」を選びます。VIVANT がモデルを配備したり、アクセス権を変更したりすることはありません。

<a id="check"></a>

## 接続を確認する

URL と必要な設定を入力すると、画面に操作ごとのリクエスト先が表示されます。会社が案内する API の URL と見比べ、ドメインとパスが合っていることを確かめてから認証情報を入力してください。プレビューの表示だけではリクエストは送信されません。

「モデルIDで追加」で公開台帳にないモデルも登録できます。モデルの API 方式は、対応する操作の URL、台帳にある API 情報、モデル名の順に候補を探します。判別できない場合は提供元に合わせて指定できます。API 方式が未指定のままでも接続先を保存できます。確認や有効化には API 方式の指定が必要です。異なる方式を使う場合は、接続先側に対応する API が必要です。

「接続確認」は任意です。登録前や編集中に使えます。登録後は「接続設定」を開くと、有効化の前後にかかわらず確認できます。**試験用のデータで実際に API を呼び出すため、利用料が発生する場合があります。** 会話履歴や業務資料は送りません。

確認に成功しても、設定の保存、モデルの利用許可、自動運用の開始は行いません。新しい接続は「接続定義を登録」で保存し、送信先と利用目的を確認してから「利用を許可して有効化」を押します。

登録済みモデルの「接続確認」では最新の成否と日時を記録します。登録前や編集中に試した結果は保存されません。接続定義を変更すると、その接続は未確認に戻ります。確認の成否と有効・無効は別々に表示されます。

初期設定のステップ3「運用モデル」または「外部接続」で、次のサービスを個別に登録・有効化できます。どちらも任意で、配備名は不要です。有効にしたサービスは[企業サイトの調査](polite-web.md#company-site)で必要なときに自動で使います。

- **Azure Document Intelligence** は APIM 経由または直接接続で使えます。Read（文字認識）、Layout（表や段組み）、Invoice（請求書）の3つが同じ接続先と認証を使います。「3モデルの接続確認」を1回押すと、この順に試験画像を送って解析の受付を確認し、最初の失敗で停止します。解析の完了や結果の精度は確認しません。「3モデルを一括登録」で保存し、「3モデルの利用を許可して有効化」でまとめて利用を許可します。
- **Azure Language** の重要語句抽出は「Azure AI サービス 直接接続」のみで利用できます。Document Intelligence とは別に「接続定義を登録」「利用を許可して有効化」の順に進みます。

<a id="apim"></a>

## API Management 経由で利用する場合

1. 会社が案内するモデル API のベース URL と配備名を確認します。管理ポータルの URL は使いません。
2. 「API Management（APIM）」を選びます。「ゲートウェイURL」に `https://models.example.org` のようなベース URL を入力します。モデルの場合は、下表の操作別のパスまで含む URL も使えます。ポート番号、クエリ、フラグメント、キーは含めません。
3. 配備名と POST 先を確認し、購読キーの入力方法を選びます。利用できるモデルと操作は購読によって異なります。初期設定では、たとえばハヤトと業務用に `gpt-6-luna`、経営ボード用に `gpt-6.2-sol` を設定します。
4. 必要に応じて[接続を確認](#check)し、モデルごとに登録・有効化します。接続先を変更するときは、無効化してから URL と購読キーを設定し直し、再度有効化します。

| 購読キーの入力方法 | 設定する内容 |
| --- | --- |
| 直接入力 | ローカル版で暗号化保存を利用できる場合に選べます。「ゲートウェイURL」には任意のベースパスも指定できます。パスの各区間には半角英数字と `.`、`_`、`~`、`-` を使えます。`.` や `..` だけの区間は指定できません。URL を変更すると入力欄のキーは消えるので、宛先を確認してから入力してください。サーバーで URL やキーを事前設定する必要はありません。 |
| サーバー設定名 | サーバーの `VIVANT_MODEL_GATEWAY_ORIGIN` が URL の初期値になります。サーバーの購読キーは入力した URL がこの設定と完全に一致する場合だけ使えます。ベースパスは指定できません。画面には `VIVANT_APIM_KEY_MAIN` などの環境変数名を入力します。変数名は `VIVANT_APIM_KEY_` に続けて英大文字、数字、アンダースコアを 1〜64 文字指定します。 |

たとえば購読キーを直接入力するテキストモデルで `https://models.example.org/team` と入力すると、画面に `POST https://models.example.org/team/models/openai/v1/responses` と表示されます。VIVANT は画面に入力した URL に次の[操作別のパス](../server/modelGateway.ts)を付けます。購読キーは `api-key` ヘッダーだけに設定します。直接接続用の `VIVANT_MODEL_KEY_*` や Entra トークンを APIM に送信することはありません。

| 操作 | パス | 利用条件 |
| --- | --- | --- |
| 会話、業務実行、経営ボード | `/models/openai/v1/responses` | Responses に対応したモデル |
| 画像生成 | `/models/openai-images/v1/generations` | PNG の Base64 応答 |
| 埋め込み | `/models/openai-embeddings/v1/embeddings` | OpenAI 形式 |
| Microsoft Decision | `/models/microsoft-decision/v1/systemone` | 配備名の初期値は `decision-1.1` |
| GPT-Live | `/models/openai-live/v1/sessions` | 配備名の初期値は `gpt-live-1`。WebRTC の SDP を交換 |
| Speech 合成、認識 | `/models/azure-speech/v1/synthesize`、`/models/azure-speech/v1/recognize` | 16 kHz、16 bit、モノラル PCM の WAV。操作別に有効化 |
| Document Intelligence | `/tools/documents/v1/analyze?model=prebuilt-read` | 文書解析を許可した購読。モデルに応じて `prebuilt-layout`、`prebuilt-invoice` に切り替え |

PDFの解析時は対象ページを `pages` で指定します。APIM 経由では同じ購読キーと受付時のチケット（`X-Core-Document-Ticket`）を使い、`GET /tools/documents/v1/operations/{operationId}` で結果を取得します。直接接続では同じリソースの `Operation-Location` を照会します。

Speech の直接接続では Ogg Opus を使います。

この APIM 接続では、購読キーを使った呼び出しが同じ購読として扱われます。エージェント単位の Entra 認証には、ゲートウェイ側のトークン検証と ID 別の権限設定、VIVANT 側のエージェント別トークン取得が必要です。APIM が Azure への転送に使うマネージド ID だけでは、呼び出したエージェントを識別できません。

## Foundry や Azure AI サービスに直接接続する場合

1. Azure 側で対象リソースの URL を取得します。モデルを使う場合は配備済みのモデルとバージョンも確認します。モデルの URL は `https://<resource>.services.ai.azure.com` または `https://<resource>.openai.azure.com` などです。末尾の `/openai/v1/` は省略できます。
2. 「接続先URL」に対象リソースの URL を入力し、モデルの場合は Azure での配備名を指定します。配備名は先頭を英数字とする半角英数字・ピリオド・アンダースコア・ハイフンの 1〜64 文字です。Azure AI サービスは配備名が不要です。Speech、Document Intelligence、Language には `https://<resource>.cognitiveservices.azure.com` を使えます。ほかのサービスは[下記の設定](#interactive-services)を確認してください。
3. サーバーの認証に使う Microsoft Entra ID または API キーを選びます。両方使える場合の既定は Entra ID です。用途ごとの送信先と使用する ID を確認し、[接続確認と登録](#check)に進みます。変更するときは無効化してから編集し、再度有効化します。

URL にポート番号、ユーザー名、クエリ、プロジェクト名、個別 API のパスは指定できません。従来の設定ファイルを使う場合は[既存の接続設定](connections.md)を参照してください。

<a id="interactive-services"></a>

### 業務の入力・閲覧に使う7サービス

[外部接続](http://127.0.0.1:4317/#connections)の「Azure AI サービス」から登録します。7サービスとも「Azure AI サービス 直接接続」のみです。登録・有効化した後の[操作方法と入力上限](connections.md#service-input)も確認してください。

- **Translator、Vision、Content Safety**　`https://<名前>.cognitiveservices.azure.com` を使います。Translator のリージョンはグローバルなら空欄にし、地域指定またはマルチサービスのリソースなら `japaneast` などを指定します。指定した値を `Ocp-Apim-Subscription-Region` で送ります。
- **Content Understanding**　`https://<名前>.services.ai.azure.com` を使います。音声・動画の解析には Azure 側で既定の生成モデルと埋め込みモデルを設定します。
- **Foundry IQ（外部接続）**　[標準の知識基盤](foundry-iq.md)は自動構築され、ここへの登録は不要です。手動検索や全社文書で使う別の Azure AI Search の `https://<名前>.search.windows.net` と既存のナレッジベース名を指定します。検索権限を持つ ID または検索サービスの API キーを使います。検索結果を業務に追加する前に、資料の共有範囲を確認してください。
- **Custom Vision**　予測リソースの `https://<名前>.cognitiveservices.azure.com` と予測キーを使います。プロジェクト ID（UUID）、公開済みイテレーションの公開名、予測の種類（画像分類・物体検出）を指定します。
- **Immersive Reader**　`https://<名前>.cognitiveservices.azure.com` と専用の Entra アプリを使います。サーバーに `VIVANT_READER_SUBDOMAIN`（URL の「名前」の部分）、`VIVANT_READER_TENANT_ID`、`VIVANT_READER_CLIENT_ID`、`VIVANT_READER_CLIENT_SECRET` を設定します。両 ID は GUID で、クライアント ID は通常の `AZURE_CLIENT_ID` と分けます。閲覧時にブラウザーがアクセストークンと文章を Microsoft の閲覧画面に渡すため、専用アプリには対象の Reader リソースに必要な権限だけを付与してください。

**接続確認の範囲**　Translator、Content Safety、Foundry IQ は試験文、Vision、Custom Vision は試験画像を送ります。Content Understanding は試験画像の解析受付までを確認します。Immersive Reader は専用トークンの取得と閲覧画面への到達を確認し、文章は送りません。閲覧権限の確認は実際に文章を送って開くときに行われます。

## サーバーで使う Microsoft Entra ID

実行環境ごとに下表の ID で推論します。ブラウザーを操作する人と同じ ID とは限りません。対象リソースで必要な推論権限を実行用 ID に付与してください。認証に失敗した場合はその呼び出しを停止します。別の ID やキーによる自動再試行はありません。

| 実行場所 | サーバー側の設定 |
| --- | --- |
| Node.js で直接起動 | `VIVANT_RUNTIME` を未設定にします。サーバーを実行するユーザーが Azure CLI で `az login` し、該当テナントのサブスクリプションを選びます。VIVANT は [az account get-access-token](https://learn.microsoft.com/en-us/cli/azure/account?view=azure-cli-latest#az-account-get-access-token) でトークンを取得します。 |
| ローカルコンテナ | `VIVANT_RUNTIME=local-container` のアプリコンテナに `AZURE_TENANT_ID` と `AZURE_CLIENT_ID` を GUID で設定し、下記のどちらかの資格情報を渡します。端末の Azure CLI へのログインはコンテナに引き継がれません。 |
| Azure Container Apps | `VIVANT_RUNTIME=azure` にし、ユーザー割り当てマネージド ID のクライアント ID を `AZURE_CLIENT_ID` に指定します。[Container Apps が発行する ID 用のローカルエンドポイントとヘッダー](https://learn.microsoft.com/en-us/azure/container-apps/managed-identity)を使います。`IDENTITY_ENDPOINT` と `IDENTITY_HEADER` はプラットフォームが設定します。 |

ローカルコンテナでは [Microsoft Entra のクライアント資格情報フロー](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-client-creds-grant-flow)を使用します。認証先は `https://login.microsoftonline.com/<テナントID>/oauth2/v2.0/token` に固定しています。ホスト側で環境変数を設定しただけではアプリに渡りません。コンテナの起動設定で次のいずれかをアプリに渡してください。

- **フェデレーション**　外部の発行者と Entra アプリの信頼関係を設定し、発行者が更新する署名済み JWT を読み取り専用でマウントします。`AZURE_FEDERATED_TOKEN_FILE` にコンテナ内の絶対パスを指定します。VIVANT は JWT の発行・更新を行いません。この設定があるときは、ファイルが不正でもクライアントシークレットを使用しません。
- **サービスプリンシパルのシークレット**　`AZURE_CLIENT_SECRET` にシークレットの値を渡します。リポジトリ、画面の接続先、コマンド履歴に値を残さず、実行用の秘密情報として管理してください。

## API キーを利用する場合

サーバーの環境変数に API キーを渡し、接続設定には `VIVANT_MODEL_KEY_EXAMPLE` のように変数名を指定します。`VIVANT_MODEL_KEY_` に続けて大文字の英字、数字、アンダースコアを 1〜64 文字使用できます。この接頭辞が付いた変数はモデル接続用だけに使ってください。

ローカルで暗号化保存を利用できる場合はキーを直接入力する方法もあります。直接入力と環境変数の参照は併用できません。[暗号化用の鍵](../server/pluginSecrets.ts)はデータベースとは別に保管します。鍵の保管場所を失うと保存済みの API キーは復元できません。Azure Container Apps での直接入力には対応していません。

## 直接接続での用途ごとの送信先

[入力の検証](../server/pluginRoute.ts)と[資格情報の取得](../server/pluginAuth.ts)はサーバーで行います。各用途に応じて同じリソース名のホストと API パスを決めます。Entra ID の認証ヘッダーは `Authorization: Bearer` です。OAuth 2.0 のスコープは表の対象リソースに `/.default` を付けます。

| 用途と公式資料 | 送信先 | Entra ID の対象リソース | API キーの送り方 |
| --- | --- | --- | --- |
| [Responses](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/responses)・[画像生成](https://learn.microsoft.com/azure/ai-services/openai/how-to/dall-e?tabs=gpt-image-1)・[埋め込み](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/embeddings) | 登録ホストの `/openai/v1/` 配下 | `https://ai.azure.com` | `api-key` |
| [GPT-Live のセッション発行](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/gpt-live-webrtc) | `<名前>.openai.azure.com/openai/v1/live/sessions` | `https://cognitiveservices.azure.com` | `Authorization: Bearer` |
| [Microsoft Decision](https://learn.microsoft.com/azure/foundry/foundry-models/how-to/use-foundry-models-microsoft-decision) | `<名前>.services.ai.azure.com/providers/microsoft/v1/systemone` | `https://cognitiveservices.azure.com` | `api-key` |
| [Speech 音声合成・音声認識](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/rest-speech-to-text-short) | [カスタムサブドメイン](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/how-to-configure-azure-ad-auth) `<名前>.cognitiveservices.azure.com` の `/tts/` または `/stt/` 配下 | `https://cognitiveservices.azure.com` | `Ocp-Apim-Subscription-Key` |
| [Document Intelligence](https://learn.microsoft.com/en-us/azure/ai-services/document-intelligence/quickstarts/get-started-sdks-rest-api) | `<名前>.cognitiveservices.azure.com/documentintelligence/documentModels/{model}:analyze`（`prebuilt-read`、`prebuilt-layout`、`prebuilt-invoice`）と同一リソースの結果取得先 | `https://cognitiveservices.azure.com` | `Ocp-Apim-Subscription-Key` |
| [Language の重要語句抽出](https://learn.microsoft.com/en-us/rest/api/language/analyze-text/analyze-text/analyze-text?view=rest-language-analyze-text-2024-11-01) | `<名前>.cognitiveservices.azure.com/language/:analyze-text` | `https://cognitiveservices.azure.com` | `Ocp-Apim-Subscription-Key` |
| [Translator](https://learn.microsoft.com/en-us/azure/ai-services/translator/text-translation/reference/v3/translate) | `<名前>.cognitiveservices.azure.com/translator/text/v3.0/translate` | `https://cognitiveservices.azure.com` | `Ocp-Apim-Subscription-Key` |
| [Content Understanding](https://learn.microsoft.com/en-us/azure/ai-services/content-understanding/quickstart/use-rest-api) | `<名前>.services.ai.azure.com/contentunderstanding/analyzers/{analyzer}:analyzeBinary`（`prebuilt-layout`、`prebuilt-audioSearch`、`prebuilt-videoSearch`）と同一リソースの結果取得先 | `https://cognitiveservices.azure.com` | `Ocp-Apim-Subscription-Key` |
| [Vision](https://learn.microsoft.com/en-us/azure/ai-services/computer-vision/how-to/call-analyze-image-40) | `<名前>.cognitiveservices.azure.com/computervision/imageanalysis:analyze` | `https://cognitiveservices.azure.com` | `Ocp-Apim-Subscription-Key` |
| [Foundry IQ](https://learn.microsoft.com/en-us/azure/search/agentic-retrieval-how-to-retrieve) | `<名前>.search.windows.net/knowledgebases('<ナレッジベース名>')/retrieve` | `https://search.azure.com` | `api-key` |
| [Content Safety](https://learn.microsoft.com/en-us/azure/ai-services/content-safety/) | `<名前>.cognitiveservices.azure.com/contentsafety/` 配下の `text:analyze` または `image:analyze` | `https://cognitiveservices.azure.com` | `Ocp-Apim-Subscription-Key` |
| [Custom Vision](https://learn.microsoft.com/en-us/azure/ai-services/custom-vision-service/use-prediction-api) | `<名前>.cognitiveservices.azure.com/customvision/v3.0/Prediction/{ID}/{操作}/iterations/{公開名}/image/nostore`（`classify` または `detect`） | 対象外 | `Prediction-Key` |
| [Immersive Reader](https://learn.microsoft.com/en-us/azure/ai-services/immersive-reader/how-to-create-immersive-reader) | `<名前>.cognitiveservices.azure.com/immersivereader/webapp/v1.0/reader` | `https://cognitiveservices.azure.com`（専用アプリのトークンを閲覧画面に渡す） | 対象外 |

## 確認範囲

`node --test server/modelGateway.test.ts` で、APIM の接続許可、認証方式の分離、登録後の送信先変更、Live の SDP 交換、Speech の WAV 形式を外部通信なしで確認できます。

`node --test server/pluginAuth.test.ts server/azureServiceCall.test.ts server/azureTextServices.test.ts server/azureMedia.test.ts server/immersiveReader.test.ts` は外部通信と CLI をテスト用の応答に置き換えます。操作ごとの URL・認証ヘッダー、環境別のトークン取得、サービスへの送信内容と結果、設定不備・中止時の動作を検査します。個別テナントの権限、配備先の存在、利用枠、実際の音声通話や推論の成否はこのテストでは確認しません。
