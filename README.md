# VIVANT（ヴィヴァン）

[Azureアーキテクチャ解説（HTML）](docs/vivant-guide.html)　・　[Copilot Studio連携](docs/copilot-studio.md)　・　[Foundry IQの構成](docs/foundry-iq.md)

> **WIP / Work in Progress（開発中）**
>
> ローカル版で、架空の会議メモを使って業務の引き継ぎから成果物の受け取りまでを確認しました。Azure版は1社・1人での試用に向けて構築手順を整備中です。実環境での配備・運用は未検証です。

<a href="art/hayato/README.md"><img src="src/hayato.svg" alt="紺色の髪で青いスーツを着たAIハヤト" width="136" align="right" /></a>

VIVANTは、**繰り返し発生する仕事をAIのチームに引き継ぎ、成果を確かめながら仕事の進め方を見直せるアプリ**です。

たとえば「会議のたびに、決まったことと担当別の作業を整理してほしい」と連絡官のAIハヤトに伝えます。ハヤトと話しながら、使ってよい資料、成果物の形、人が最後に判断することを決めます。一度試して承認された手順は、次の会議のメモにも使えます。

[ローカル版の使い方](docs/local-guide.md) · [Azureの構築手順](infra/README.md) · [開発ロードマップ](ROADMAP.md) · [MIT License](LICENSE)

## 仕事を引き継ぐ

| 流れ | VIVANTでできること |
| --- | --- |
| 相談する | 「連絡官」でハヤトにテキストか音声で相談します。同じスレッドで要件を訂正し、工程と担当の案を確認できます。 |
| 試す | 業務を登録すると、5人のAI経営ボードが設計を審議します。全員が賛成すると、試行用の入力で手順を試します。独立した検査と試行後の全員承認を経て、通常の実行に進めます。 |
| 成果を受け取る | 事実の裏付けが必要な仕事ではAIシオリが原資料と照合します。AIリツは全件を独立してレビューします。「実行・成果物」で結果や修正が必要な箇所を確認できます。 |
| 改善する | 「作戦室」で進捗、担当、AI利用費の概算を確認できます。AI経営ボードは日次で業務ごとの改善を審議します。複数の業務をまとめたり担当を移したりする週次の再編案は、人が最終判断します。 |

[業務の設計と承認](docs/board.md) · [モデルと情報源の選び方](docs/connections.md) · [会話と業務の保存](docs/chat-storage.md)

## ローカルで試す

[環境別の準備](infra/local/README.md#requirements)を確認し、Linux amd64のコンテナを実行できるDockerとComposeを用意します。Windows、macOS、Linuxで起動コマンドは共通です。ローカル版は1人用で、ログイン機能や利用者ごとの権限制御はありません。**外部に公開せず、架空の資料で試してください。**

```sh
git clone https://github.com/hrkd83/vivant.git
cd vivant
docker compose up --build -d --wait
```

[初期設定](http://127.0.0.1:4317/#setup)を開きます。初回はMicrosoft Learnの公開情報からモデルとAzure AIサービスの候補を取得します。ここまではAIモデルの契約や認証情報を使いません。

1. 会話・業務実行・審議に使う[モデルの接続を登録し、利用を許可](docs/plugin-auth.md)します。音声は任意です。標準のコンテナには、端末のAzure CLIのログイン情報は引き継がれません。 APIMを使う場合は起動前に[接続先と購読キーの参照先](docs/plugin-auth.md)をサーバーに設定します。
2. 「企業の原則」に、仕事で優先することや人に残す判断を登録します。**実際のモデルを使う相談・試行・審議には利用料がかかります。** 「自動運用を開始」を押すと、アプリの稼働中に[標準の定例業務6件](docs/board.md#routines)が実行条件に従って動きます。
3. [連絡官](http://127.0.0.1:4317/#liaison)で「新しい会話」を開き、次のように依頼します。

> 会議メモを貼るたびに、決定事項と担当別の作業を表にしてください。提案と決定は分け、担当や期限が不明なら「要確認」と書いてください。原文の行番号を付け、私が確認する下書きにしてください。

「業務の下書きを作る」から「この業務を登録」に進みます。試行には架空のメモを使い、承認後に別のメモを「今回の入力」に渡して実行します。[ローカルでの検証例](ROADMAP.md#first-run)では、封筒の枚数について当初案の「20枚」と決定した「12枚」を区別し、決まっていない期限は「要確認」と記した下書きができました。

`docker compose stop` で停止し、`docker compose up -d --wait` で再開します。会話や成果物はPostgreSQL 17の専用ボリュームに残ります。[コンテナの構成と再接続](infra/local/README.md)

## Azureで試す

[構築手順](infra/README.md)に沿って、専用の仮想ネットワーク、Container Apps環境、Container Registry、PostgreSQL、Microsoft Foundryを用意する設計です。モデルを提供する既存のFoundryは別途接続します。

| 段階 | 確認すること |
| --- | --- |
| `foundation` | 基盤を作成し、非公開のDBへ管理端末から接続できることを確認します。 |
| `application` | DBの初期設定とイメージの登録を済ませ、本体を非公開で配備します。 |
| `access` | Microsoft Entra IDと接続元IPで試用者を限定し、サインインと会話の保存・復元を確認します。続いて[ハヤトの登録とモデル接続](infra/hosted.md)を試します。 |

アプリが0台でも、DBやネットワークなどに費用がかかります。[試用期間別の費用](infra/cost.md)を確認し、検証の終了日と残すデータを決めてから配備してください。

## 開発と構成管理

クローン後、リポジトリのルートで `node scripts/check-public-data.mjs install` を実行し、Gitフックを有効にします。実環境の値、秘密情報、検証記録はGitに含めません。[コミット・プッシュ・マージ時の検査と監査基準タグ](docs/public-data.md)

以前のローカル版を使っていた場合は、起動前に[台帳と鍵の移行手順](docs/local-guide.md#migration)を確認してください。

| 場所 | 役割 |
| --- | --- |
| [src/](src/) · [server/](server/) · [agents/](agents/) | Reactの画面、Node.jsの業務API、Microsoft Agent Frameworkの実行環境 |
| [params/](params/) | [dev](params/dev.example.json)・[stg](params/stg.example.json)・[prod](params/prod.example.json)の入力例とスキーマ。`environmentName` と `productName` でリソース名を揃えます。 |
| [infra/config/](infra/config/) | 環境別の標準設定とサービスごとの容量設定 |
| [infra/main.bicep](infra/main.bicep) · [infra/modules/](infra/modules/) | Azure構成の起点とリソース別の定義 |
| `.local/<environment>/` | 環境固有の入力は `params.local.json`、秘密情報は `secrets/`、状態は `state/`、生成した入力は `generated/`、検証記録は `evidence/` に保存します。 |
| `.azure/` | Azure Developer CLI（azd）が管理する環境設定と配備出力 |

push前に[変更内容に応じてローカルで検証](docs/local-guide.md#verify)します。`pnpm verify` でビルド、配備設定のテスト、サーバーテストをまとめて実行できます。GitHubで同じ検証が必要なときは[ActionsのVIVANT CI](https://github.com/hrkd83/vivant/actions/workflows/ci.yml)を手動で実行します。機微情報の検査は引き続き自動で実行されます。

承認済みの業務には[繰り返し実行](docs/local-guide.md#recurring)を設定できます。中断時は確定済みの工程を保持し、外部処理の結果が不明な回は照合を待ちます。Azureでの動作検証や外部への自動配信は今後の課題です。[現行仕様](docs/platform.md) · [検証記録](WORKPLAN.md) · [技術設計](docs/architecture.md)

## ライセンス

ソースコードと付属文書は[MITライセンス](LICENSE)で公開しています。外部サービス、依存パッケージ、第三者の名称・商標には各権利者の条件が適用されます。
