# Vivant 作業計画

2026年12月23日更新　[稼働ロードマップ](ROADMAP.md) · [Azureでの試用手順](infra/README.md)

**次に進めるのは[目標2のAzure試用](ROADMAP.md#azure)。** 別PCでの手動実行は完了した。Azureで同じ業務を手動で再現し、その環境で[目標3の定時実行と復旧](ROADMAP.md#autonomy)を検証する。

サービス提供前は現行仕様に統一し、旧仕様との互換性を保つための分岐や移行処理は追加しない。

<a id="gateway"></a>

## 追加の作業　ゲートウェイ接続と自律運用

ローカル版はEntra Agent IDの発行を前提とせず、APIMの購読キーで稼働を確認する。AzureではFoundryへの配備後も購読キーを使い、個別のIDを管理できるようになってから認証を移行する。Vivantの台帳上のIDとEntra Agent IDの対応を確認できることが移行の条件となる。

| ID | 状態 | 作業 | 完了と判断する条件 |
| --- | --- | --- | --- |
| 40 | 検証待ち | APIM購読キーでモデルを利用する | 接続先と認証を分けて登録し、初期設定、会話、画像生成、音声、審議、手動業務、定期実行と定例業務を対象環境で確認する。[模擬APIでの試験](server/modelGateway.test.ts)を追加した。 |
| 41 | 一部完了 | [定期実行と復旧](ROADMAP.md#autonomy) | Azureで停止状態からの起動、連続2回の入力と成果、停止・再開、重複防止、工程再開と照合待ちを実測する。[台帳と中断の試験](server/recurring.test.ts)を追加した。 |
| 42 | 一部完了 | [Foundry Hosted Agent](infra/hosted.md) と Entra Agent ID の管理 | [Azure試用](ROADMAP.md#azure)では本部12人を個別に配備し、社員台帳のIDと各エージェントの固有のプリンシパルIDを照合する。起動・停止、再配備と退役時の対応を確認する。[委託チーム](ROADMAP.md#release)も配備・照合を終えた人から移行対象とする。 |
| 43 | 未着手 | 42の後にゲートウェイのEntra認証を整備する | API用Entraアプリに必要なモデル操作のアプリケーション権限を定義し、対象IDだけに割り当てる。APIMで本人委任とアプリ単独を区別し、ID別の利用枠、監査、権限外の拒否と失効を確認する。 |
| 44 | 未着手 | 42・43の後にVivantを購読キーからEntra認証へ移行する | 実行するHosted Agent自身のIDで対象APIのトークンを取得・更新する。既存の業務・予定を保持し、権限を再確認して段階的に切り替える。ゲートウェイの記録で本人性を照合し、失効時にキーへ自動で戻らないことを確認後、不要な購読キーを撤去する。 |
| 45 | 未着手 | [Azure Languageの重要語句抽出をTool Gatewayの標準APIに追加](#gateway-key-phrases) | Tool Gateway担当が既存リソースへの影響と追加費用を調査し、APIとポータルでの試用機能を整備する。両認証方式で日本語・英語の一括抽出を実環境で確認し、通常の監査ログに本文や抽出結果が残らないことを検証する。 |
| 46 | 未着手 | [Tool Gateway に Azure AI 7サービスの標準 API を依頼](#gateway-services) | ID 45 と併せて公開仕様と費用を確認する。ゲートウェイ側の提供後、Vivant で APIM を選択して接続確認・許可・実行・停止を検証する。 |
| 47 | 未着手 | [任意のモデル・外部情報源・Hosted Agent の標準 API と個別設定を確認](#gateway-services) | Claude・Gemini・A2A・Hosted Agent の不足分と REST・MCP の設定条件について回答を受け、提供対象と両リポジトリの分担を確定する。 |

## 未完了の作業

当初の36件は **完了33件、検証待ち1件、一部完了1件、未着手1件**。完了は各項目に記載した範囲で判定し、過去の検証記録と現行の実装・テストを照合した。全件を同じ端末やAzureで再試験したという意味は含まない。

| ID | 状態 | 残る作業 | 完了と判断する条件 |
| --- | --- | --- | --- |
| 20 | 検証待ち | [隔離レンダラー](docs/web-renderer.md)のLinux検証 | 対応環境で許可した動的ページを取得でき、接続制限と終了後の回収が働く。Macで確認した範囲と分けて記録する。 |
| 29 | 未着手 | [OIDCと管理者専用の外部接続管理](ROADMAP.md#oidc-admin) | 管理者に限定した操作を画面とAPIの両方で確認し、権限変更後の結果と監査記録を残す。複数人に開放する前に行う。 |
| 36 | 一部完了 | [Document IntelligenceとLanguage](docs/connections.md#official-feeds)の実接続と費用 | 実サービスでRead・Layout・Invoiceの受付、企業調査でのRead・Layoutの解析結果、Languageの重要語句抽出を確認する。ページ数・テキストレコード数と単価から概算を算出し、単価が得られない場合は未算出と表示する。 |

## 作業別の記録

「完了」は記載した条件を満たしたもの、「検証待ち」は実装済みで対象環境の確認が残るもの、「一部完了」は実装も残るもの、「未着手」は要件を決めた段階を示す。試験へのリンクは再確認に使える関連テストを示す。

### 01〜18　委託、審議、定例業務

定例4件・5件は追加当時の件数。現在はID 24の**定例6件・標準承認済み**を初期状態とし、既存の保留・停止・投票の履歴は保持する。

| ID | 状態 | 作業と完了条件 | 担当 | 実装・検証の記録 |
| --- | --- | --- | --- | --- |
| 01 | 完了 | 外部接続のDecisionだけにあった「接続テスト」を撤去する | 接続・画面 | ボタン、結果、専用APIを削除。連絡官の通話確認は維持 [試験](server/connectionPages.test.ts) |
| 02 | 完了 | 1人のAI社員が業務に応じて複数のモデルを使う | メイン・モデル実行 | 実モデルでAI社員1人が音声認識、検索、原稿作成、音声合成、画像生成を完了 [試験](server/agentModel.test.ts) |
| 03 | 完了 | 業務デザイナーが合成データで単体比較し、採用根拠を工程と審議に表示 | メイン・画面 | 7例でLunaとDecisionを実測。本文、画像、検索も用途別の評価を実装 [試験](server/assetBenchmark.test.ts) |
| 04 | 完了 | 工程の条件分岐、合流、繰り返しと停止を設計し、試行・通常実行で同じ経路規則を使う | メイン・審議 | 配送・返品・要確認の3経路は実モデル。再訪、上限保留、週次の未訪問担当は外部応答を置換して検証 [試験](server/workflow.test.ts) |
| 05 | 完了 | 公式単価の定例更新を委託業務に登録し、DBと試算に反映 | 公開料金・メイン | Azure公開料金の15モデル・72メーターを取得。欠損、再起動、失敗時の前回値維持をテスト [試験](server/officialRates.test.ts) |
| 06 | 完了 | グローバル標準の定義を自動登録し、リタイア済み・予定と環境別の利用可否を分離 | 提供情報・メイン | 公式3資料を取得。モデルIDごとの定義、バージョン別廃止日、配備・設定照合と可否を実装 [試験](server/officialCatalog.test.ts) |
| 07 | 完了 | 日次の業務改善会議を登録し、廃止の近いモデルの移行案を再評価 | 審議・メイン | 既存の定例会議に連携。廃止30日前から新規候補を除外。代替には試行前後の全員承認が必要 [試験](server/modelLifecycle.test.ts) |
| 08 | 完了 | 週次の業務横断改善会議を登録し、人の最終承認と組織ナレッジを維持 | 審議・画面 | 比較できる2業務以上で開催。日次・週次の二重起動を避け既存会議と同じ実績を記録 [試験](server/boardScheduler.test.ts) |
| 09 | 完了 | 作戦室、委託業務、実行履歴、連絡官でAI利用費を見えるようにする | メイン・会計・画面 | DBで利用量と当時の概算を保存。実モデル23呼び出しの費用を一時DBで確認。未算出・導入前の利用を区別 [試験](server/usage.test.ts) |
| 10 | 完了 | 統合とローカル反映 | メイン | Docker・PostgreSQL構成を実装。既存台帳の維持とブラウザでの定例業務・利用費表示を検証。 [試験](server/ledger.test.ts) |
| 11 | 完了 | 4件とも通常の委託業務に登録。専用スレッドと2段階の開始審議、AIシオリとAIリツの必須検査を付ける | 登録・メイン・画面 | 当初の4件に専用スレッド、二段階審議、品質確認を導入。初期承認はID 24で改定。試行時に台帳を更新せず、通常実行の合格後に保存する。 [試験](server/presetAssignments.test.ts) |
| 12 | 完了 | プリセットは削除不可。日次の改善案は試行し、承認後に反映。週次の統廃合・異動の対象から4件すべてを除外 | 登録・審議・メイン | 初期の4件で削除禁止、日次改善後の工程変更、品質保留時の現状維持と週次対象外を確認。現行の対象は定例6件。 [試験](server/presets.test.ts) |
| 13 | 完了 | 中断した審議を未承認のまま記録し、欠票と有効な投票を区別 | メイン | 欠票や通信障害による中断時に、有効な票を保存し未承認のまま維持する回帰試験を実装。 [試験](server/board.test.ts) |
| 14 | 完了 | 提供価値で業務を束ね、作戦室と委託業務に担当と成果を表示。4件の個別管理を維持 | メイン・作戦室 | 「Vivantの安定運用と継続改善」に当初の4業務をまとめ、各業務の承認・成果物・配置を維持したままチームを登録・選択・解除できることを確認。 [試験](server/portfolio.test.ts) |
| 15 | 完了 | 外部接続のAIモデルとツールを別ページにする | 接続・画面 | モデルとツールの独立画面、API・MCP・A2Aの表示とタグ編集を検証。 [試験](server/connectionPages.test.ts) |
| 16 | 完了 | 固定12人を経営ボード5人・本部7人に分け、AI社員名簿を動的な業務担当だけにする | 名簿・作戦室 | 本部7人と経営ボード5人を独立表示し、動的社員名簿と配備情報の表示を検証。 [試験](server/directory.test.ts) |
| 17 | 完了 | 5つ目の定例業務と「経営ブログ」を追加し、役員別に毎日1記事を社内掲載する | 執筆・定例・画面・メイン | [執筆・掲載・閲覧](docs/board.md#blog)を実装。試行と検査不合格では掲載せず、日本時間で1日1本。初回の保留後、再審議で承認・掲載済み（項目26） [試験](server/blogAuthor.test.ts) |
| 18 | 完了 | 公開API、公式表の取得、Web検索の対応範囲を整理 | メイン | [取得方式と管理範囲](docs/connections.md#公開情報の読み取りと検索)を記録。既存の定例専用取得と一般のツールを区別。検索権限追加やAzure変更なし |

### 19〜36　外部接続、初期設定、モデル管理

| ID | 状態 | 作業と完了条件 | 担当 | 実装・検証の記録 |
| --- | --- | --- | --- | --- |
| 19 | 完了 | Responses APIのWeb検索をツールとして管理。出典と検索回数・費用を確認 | 検索・統合 | Responses APIによるWeb検索と引用・検索単価の概算を検証。 [試験](server/webSearch.test.ts) |
| 20 | 検証待ち | 公開ページの取得・抽出・巡回、動的ページの隔離レンダリングに節度ある共通ルールを適用 | Web取得・統合 | [取得規則](docs/polite-web.md)を実装。Microsoft Learn 3ページからGlobal Standard 107件と廃止情報を読み取り。動的ページ用の[隔離レンダラ](docs/web-renderer.md)は任意。Mac上の遮断テストのみで、Linuxでの実稼働は未検証 [試験](server/politeWeb.test.ts) |
| 21 | 完了 | 外部接続のツール画面、情報源の選定と承認、API・MCP・A2A連携 | メイン | 実装済み。一般向けのWebツール4件と定例専用2件、読み取り専用のAPI・MCPとA2Aの完了結果。公開条件は審議で固定し、出典は受領した情報から生成 [試験](server/gateway.test.ts) |
| 22 | 完了 | 現行業務の外部接続を提案する定例会議。経営向け要約と技術者向け手順のHTML | 審議会・統合 | [第6の定例業務](docs/advisory.md)を実装。新規DBと既存環境の両方で専用スレッドを確認。利用権限や接続先は変更しない [試験](server/boardScheduler.test.ts) |
| 23 | 完了 | Firecrawlの公開実装を参考に取得先負荷の低減と抽出の精度を改善 | Web取得・統合 | [対象・除外パスと共通抽出条件](docs/polite-web.md)、見送りの内訳、[取得権と待機のDB共有](server/webPacing.ts)を実装。検索にResponses APIを使用し、Firecrawl自体は利用しない [試験](server/webPacing.test.ts) |
| 24 | 完了 | 導入時に定例6業務を標準承認済みで登録。試行済みの保留案件を上書きしない | 定例・統合 | 新規導入で定例6件を標準承認済みにし、専用スレッド6件を作成。個別の審議・停止履歴は保持 [試験](server/presetAssignments.test.ts) |
| 25 | 完了 | 初回の公式台帳取得からモデルを選び、登録・有効化・無効化を管理 | 接続UI・統合 | 公式表からの初回取得と未許可からの登録・明示許可・無効化・解除をChromeで確認 [試験](server/installation.test.ts) |
| 26 | 完了 | 経営ブログの再審議 | 統合 | 経営ブログの開始審議、再設計、審査後の掲載を検証。 [試験](server/blogAuthor.test.ts) |
| 27 | 完了 | 取得元の負荷を抑えるHTTPキャッシュと条件付き取得 | Web取得 | [公開情報の再利用と再検証](docs/polite-web.md)を実装。取得拒否時のIP切り替えは行わない [試験](server/webTransport.test.ts) |
| 28 | 完了 | 企業ごとのモデル接続定義と認証。Entra IDを推奨し、APIキーにも対応 | 認証・鍵管理・画面・統合 | [企業ごとの認証設定](docs/plugin-auth.md)と利用許可の分離、鍵の暗号化を実装。隔離環境で保存・再起動を確認 [試験](server/pluginSecrets.test.ts) |
| 29 | 未着手 | OIDC導入時に外部接続を管理者用メニューへ移しAPIも権限制御 | 統合 | [目標5の完了条件](ROADMAP.md#oidc-admin)を定義済み。Azure試用時の本人限定ログインは、管理者と一般利用者を分ける機能を含まない。 |
| 30 | 完了 | 管理者の初期設定。モデル取得、会話、定例実行とボード、企業の原則、開始の5段階 | ウィザード・実行・検証・統合 | [初期設定](http://127.0.0.1:4317/#setup)を実装。再設計や開始投票を追加せず、選択保存と開始を分離。既存組織は手順をプレビュー可能 [試験](server/installation.test.ts) |
| 31 | 完了 | モデル台帳の版の照合を改善 | 定例・統合 | [提供表と廃止日の照合](server/officialCatalog.ts)を実装。版が特定できない場合はモデル全体の廃止日を確定しない。 [試験](server/officialCatalog.test.ts) |
| 32 | 完了 | 初期設定後の廃止対応と音声未設定時の動作を確認し、用途別にモデル選びを案内 | 審議・実行・音声・統合 | [初期設定](src/SetupWizard.tsx)で用途・推論強度・廃止間近の注意と再選定の設定を案内。日次の見直しと音声未設定時の表示を実装。 [試験](server/board.test.ts) |
| 33 | 完了 | 共通モデルも廃止前に交代し、許可済みの候補が足りなければ準備内容を早めに示す | 接続・審議・画面・統合 | 共通6用途の後継候補を90日前から点検。候補不足の通知、候補の試行、切替前後の投票と再起動後の利用を模擬応答で試験する。 [試験](server/modelLifecycle.test.ts) |
| 34 | 完了 | Decisionも他モデルと同じ台帳と許可、廃止の流れに統一 | 接続・業務実行・画面・統合 | [公式台帳への追加](server/officialCatalog.test.ts)、利用許可、選定役と分類器の独立した移行、旧版の候補除外を実装。 [試験](server/decisionMigration.test.ts) |
| 35 | 完了 | [企業サイトから企業の原則を仮入力](docs/polite-web.md#company-site) | 公開サイト取得・探索・企業設定・統合 | 実サイト4社でトップURLからの[事業に応じた探索](server/companyProfile.test.ts)と分析を確認。サイトと手動資料は[経営ボードのモデルを共用](server/companyComparison.test.ts)。実サイトでは登録前まで、一時DBの[画面試験](scripts/check-company-site.mjs)では適用範囲と戦略の選択、未確定プレビュー、補足、登録、[引用の再照合](server/companyResearch.test.ts)まで確認した。 |
| 36 | 一部完了 | Azure AIサービスも公式台帳で更新し初期設定から選択 | 台帳・接続・企業設定・検証 | [公式一覧](docs/connections.md#official-feeds)の取得をローカルで確認。Speechの固定追加を廃止。「運用モデル」でDocument IntelligenceとLanguageを個別に任意設定できる。Document Intelligenceの[3モデルの一括確認・登録・利用許可](docs/plugin-auth.md#check)、[企業調査での自動利用と手元のPDFの送信前確認](docs/polite-web.md#company-site)に対応。両サービスの実接続は未検証で従量料金の算出は未対応。[台帳の試験](server/azureServiceCatalog.test.ts)・[PDFの判定試験](server/documentAnalysis.test.ts) |

### 37〜39　公開とAzure試用の準備

| ID | 状態 | 作業と完了条件 | 担当 | 実装・検証の記録 |
| --- | --- | --- | --- | --- |
| 37 | 完了 | 製品概要と検証状況を整理し、詳細な手順を分離 | 文書 | [README](README.md)と[ローカル版の手順](docs/local-guide.md)に、試用方法、実装済みの機能、未検証範囲を記載 |
| 38 | 完了 | 公開前の機微情報チェックと監査基準タグ | 開発環境 | [Gitフックと監査タグ発行](docs/public-data.md)を導入。隔離したGitリポジトリで12件合格し、[GitHubの3つの保護規則](https://github.com/hrkd83/vivant/rules)を有効化。発行済みの範囲は[公式タグ](https://github.com/hrkd83/vivant/tags)で確認する。 |
| 39 | 完了 | Azure構成、環境別入力、ローカルの保存場所を統一 | 基盤・本体 | [配備設定](infra/README.md)と[ローカル移行手順](docs/local-guide.md#migration)を統一。Bicep 7件、環境別の入力例3件、[入力検査](tests/deployment.test.ps1)と[保存先のテスト](server/localPaths.test.ts)を確認。Azureへの配備は目標2で管理する。 |

<a id="gateway-key-phrases"></a>
<a id="gateway-services"></a>

### 45〜47　Tool Gateway 担当への依頼

2026年12月23日、Tool Gateway の標準 API 定義と実装を読み取り専用で照合した。**依頼文は作成済みで、まだ送付していない。** Azure の実際の公開状況、契約、権限、疎通は未確認。

| 区分 | 照合結果と次の作業 |
| --- | --- |
| ID 45・46　標準 API の不足 | [Vivant の直接接続](server/azureServices.ts)のうち、Azure Language の重要語句抽出と、従来「接続未対応」だった7サービスの計8件。7件は[呼び出し](server/azureServiceCall.ts)と[模擬試験](server/azureServiceCall.test.ts)を実装済み。ID 45 の依頼を下記に統合した。 |
| 既存 API の利用 | [APIM の8操作](server/modelGateway.ts)と[文書解析の結果取得](server/documentGateway.ts)は標準定義と経路が一致する。配備先での確認は ID 40、企業調査での実接続と費用確認は ID 36 で行う。 |
| ID 47　追加の確認 | [任意のモデル形式](server/model.ts)、[外部情報源](server/gateway.ts)、[Hosted Agent](server/hostedSessions.ts)について、標準 API がないものと個別設定が必要なものを区別する。利用先と公開範囲を決めてから個別に着手する。 |

標準 API の定義、モデルの公開条件、文書解析と Web 検索の仕様を確認した。利用できるモデルは、実際に公開されている配備によって変わる。

Vivant では API 仕様の確定後に[接続経路](server/modelGateway.ts)・[認証](server/pluginAuth.ts)・[設定画面](src/ModelPlugin.tsx)・[接続確認](server/checkModelOperation.ts)・実行処理を更新する。直接接続の設定と利用許可を維持し、APIM 経由への切替時は送信先を改めて確認する。

#### Tool Gateway 側に渡す依頼文

```markdown
Tool Gateway 担当の方へ

Vivant の「外部接続」で利用する Azure AI サービスを、社内のゲートウェイ経由でも利用できるようにしたいと考えています。以下の8件について、既存の標準 API と同じ方法で登録・配備・試用できるよう、Tool Gateway の整備をお願いします。今回の作業対象は Tool Gateway 側です。Vivant 側の接続設定と呼び出し処理の変更は、確定した仕様を受けてこちらで行います。

## 着手前の確認

まず、現在のブランチの標準 API 定義、個別に追加済みの API の有無、提供元の対応リージョン・廃止予定・新規利用条件をご確認ください。既存 API で満たせる操作はその経路をご案内ください。追加が必要なものは、既存リソースの再利用可否、必要な権限・ネットワーク・配備、既存利用者への影響、初期費用と従量費用の見込みを実装前にお知らせください。実環境への反映、課金を伴うリソース作成や権限変更は、対象と費用を合意してからお願いします。

## 標準 API としてお願いしたい8件

以下は公開パスの案です。既存の命名規則に合わせて調整いただけます。Vivant が現在送っている形式と、結果の中で利用する項目を添えました。変更が必要な場合は対応表をお願いします。

1. **Azure Language の重要語句抽出**（Vivant の作業計画 ID 45）
   `azure-language-v1` の `POST /tools/language/v1/key-phrases` をお願いします。企業サイトや IR 資料、PDF から取り出した日本語・英語の文章を、最大5文書、各3,000文字で一括分析します。`KeyPhraseExtraction`、`analysisInput.documents`、`parameters.loggingOptOut=true` を使い、文書 ID、`results.documents[].keyPhrases`、文書ごとのエラーを保持してください。既存の `pii-v1` は個人情報の検出・マスキング用です。接続構成の再利用可否を確認し、将来の固有表現抽出・言語検出・感情分析も別操作として追加できる形を希望します。

2. **Translator**
   `POST /tools/translator/v1/translate?to={language}` で原文の言語を自動検出し、指定言語に翻訳します。最大50,000文字の `[{"Text":"…"}]` を送り、`translations[].text` と `to` を利用します。リソース固有のリージョン指定はゲートウェイ側で管理してください。

3. **Content Understanding**
   `POST /tools/content-understanding/v1/analyze?analyzer={analyzer}` と `GET /tools/content-understanding/v1/operations/{operationId}` をお願いします。PNG・JPEG・PDF は `prebuilt-layout`、WAV・MP3・Ogg（Opus）は `prebuilt-audioSearch`、MP4 は `prebuilt-videoSearch` に送り、最大4 MiB のバイナリを扱います。音声・動画で必要な生成・埋め込みモデルもご確認ください。文書解析のチケット方式を参考に、受付時の 202、同じ呼び出し主体による期限付き照会、処理中の再照会間隔、完了・失敗を区別し、本文と要約を取得できるようにしてください。結果の照会先はゲートウェイ内に限定してください。

4. **Vision**
   `POST /tools/vision/v1/analyze` で PNG・JPEG（最大4 MiB）を受け取り、画像タグと OCR を同時に実行します。`features=tags,read` に相当するタグ名・確信度と、読み取った文字を行ごとに利用します。

5. **Foundry IQ**
   `POST /tools/foundry-iq/v1/knowledgebases/{alias}/retrieve` で Azure AI Search の登録済みナレッジベースを検索します。質問は最大4,000文字、`intents[].type=semantic`、`retrievalReasoningEffort.kind=minimal`、`outputMode=extractiveData` で、最大3件・5,000トークンの抜粋と参照 ID を利用します。利用主体ごとに検索先と文書の閲覧権限を確認し、検索範囲が広がらないようにしてください。

6. **Content Safety**
   `POST /tools/content-safety/v1/text` と `POST /tools/content-safety/v1/image` をお願いします。文章は最大10,000文字、PNG・JPEG は変換前で最大4,000,000バイトです。画像は `image.content` に Base64 で渡します。`FourSeverityLevels` で Hate・SelfHarm・Sexual・Violence の分類と深刻度（0・2・4・6）を返してください。Base64 化後のサイズも WAF と APIM でご確認ください。

7. **Custom Vision**
   `POST /tools/custom-vision/v1/models/{alias}/classify` と `POST /tools/custom-vision/v1/models/{alias}/detect` で、登録済みのプロジェクトと公開済みイテレーションを利用します。PNG・JPEG（最大4 MiB）を保存しない予測操作 `image/nostore` に送り、タグ・確率と、物体検出時の位置を取得します。予測キーが必要な場合はゲートウェイ側の秘密管理に限定してください。

8. **Immersive Reader**
   `POST /tools/immersive-reader/v1/sessions` など、閲覧画面を安全に起動する方式をご提案ください。現行はサーバーが専用の Entra アプリで起動用トークンを取得し、ブラウザーが Microsoft の閲覧画面を開いて、最大10,000文字をその画面に直接渡しています。専用リソースに権限を限定した短期の起動情報とサブドメインを想定しています。共用 ID のトークンやクライアントシークレットは返さず、起動情報を URL・ログ・本文監査に残さないでください。ブラウザーからの直接通信、許可するオリジン、本文の監査範囲を明示し、全通信の中継が必須の場合は実現可否と代替案を先にお知らせください。

## 既存の経路で確認をお願いしたいこと

- Chat Completions、Responses（`web_search` を含む）、OpenAI の画像生成・埋め込み、Microsoft Decision、GPT-Live の WebRTC セッション作成、Azure Speech の合成・認識は標準定義を利用します。対象配備での Decision の応答モデル名と大文字・小文字、検索結果の引用、画像の PNG（`b64_json`）、Speech の WAV（16 kHz・16 bit・モノラル）をご確認ください。
- Document Intelligence は `POST /tools/documents/v1/analyze?model=...` と `X-Core-Document-Ticket` を使う `GET /tools/documents/v1/operations/{operationId}` を利用します。Read・Layout に加え、`prebuilt-invoice` も同じ経路で受付から結果取得まで可能かご確認ください。モデルの可否は提供元が判定するため、Invoice 専用 API の追加は求めていません。

## 追加でご相談したい接続

下記は8件と分け、標準提供の可否、個別設定で対応できる範囲、残る作業をお知らせください。対象の契約や接続先が決まってから実装範囲を相談させてください。

- **Claude Messages** は手動での公開例を確認しました。`POST /models/claude/v1/messages` の標準定義化と `anthropic-version`（現行 `2023-06-01`）の引き継ぎをご検討ください。
- **Gemini Interactions** は標準の公開操作を確認できませんでした。Google への送信条件、認証と費用を確認し、`Api-Revision`（現行 `2026-05-20`）と `store=false` を維持した専用 POST の提供可否をお知らせください。Claude と Gemini を採用する際は、Vivant 側で認証ヘッダーをゲートウェイ仕様に合わせます。
- **A2A と Hosted Agent** は標準の公開操作を確認できませんでした。A2A は v0.3.0 の `tasks/get`（`historyLength=0`）で許可済みタスクの完了結果だけを取得します。Foundry Hosted Agent は専用プロジェクトのセッション作成・状態取得・停止と `invocations_ws` を使います。それぞれ標準経路の提供可否と本人・権限の照合方法をご確認ください。
- **外部 REST・MCP** は登録先ごとの対応を希望します。既存の固定転送と外部 MCP の仕組みで、読み取り専用の GET・固定 JSON の POST、セッション ID が不要で JSON 応答を返す MCP での `resources/read` または `tools/list` と `tools/call` を扱えるかご確認ください。任意 URL への中継は不要です。

## 共通の実装・受入条件

- 標準 API の定義、公開計画、APIM ポリシー、必要なインフラ設定、WAF、Portal のカタログ・試用画面と仕様書をそろえてください。利用できないリソースがある場合は、既存 API の配備や利用に影響しない方法をご提案ください。
- 入口は APIM 購読キー（既定ヘッダー `api-key`）と Microsoft Entra の本人委任 Bearer（`Gateway.Invoke`）に対応し、既存の認可と利用枠を適用してください。下流は固定した接続先と最小権限のマネージド ID を優先し、必要な例外を明記してください。アプリ単独の認証移行は別途扱います。
- 通常の診断・監査ログには入力本文・結果・資格情報を残さず、要求 ID、操作、成否、利用量と課金単位を照合できるようにしてください。別系統の本文監査については、取得対象・除外項目・保管先・閲覧権限を事前に明示し、キー、トークン、照会チケットの除外を実測してください。
- 合成データで自動テストを追加し、両認証方式の成功、権限外の拒否、入力形式・上限超過、期限切れ・別主体による照会、429、提供元の障害、既存 API の回帰を確認してください。接続確認用の合成サンプルと、確認できる範囲もご提示ください。実環境での受入では、非同期解析は完了結果まで、Reader は実際の画面起動までをご確認ください。
- 最後に、操作ごとの確定パス・メソッド、ヘッダー、入力例・応答例、上限・タイムアウト・再試行条件、エラーと料金単位、利用開始手順を共有いただけると助かります。ローカル試験、配備、実環境での疎通結果は区別し、未確認の項目と次の確認手順もお知らせください。

よろしくお願いいたします。
```

## 運用の開始

1. 初回は[定例業務6件](docs/board.md#routines)を標準承認済みで登録し、公式台帳の候補収集を開始する。実際のボード投票と区別して記録する。
2. 初期設定で接続を登録して利用を許可する。実行と審議に使うモデルを明示し、企業の原則を登録して「自動運用を開始」を押すと実行時期に応じて定例が動く。運用開始後も品質確認と日次改善を適用する。週次の再編は通常業務2件以上が対象で、定例は除外する。
3. 導入済み環境の審議中、保留、停止、個別変更は維持する。変更後の設計は通常の審議にかける。

## 更新方法

- 依頼ごとに固定ID、担当、完了条件を追加する。未完了の項目には次の作業と判定方法を明記し、完了したら上の一覧から外して記録を残す。
- 確認した日、環境、実モデルか模擬応答か、結果が分かるテストや文書を記録する。環境固有の入力、原本、実行ログは `.local/<環境名>/` で管理する。
- 目標の順番や完了条件が変わる場合は[ロードマップ](ROADMAP.md)も更新する。
