# Git に公開する前の検査

実際の組織名、Azure の識別子、接続情報、業務データを公開する前に止めるための検査です。実環境の配備設定は `.local/<環境名>/`、azd のローカル状態は `.azure/` に置きます。ローカル版の `.data/` と `.private/` も Git 対象外です。配備用のシークレットはファイルに保存しません。

## クローンごとに一度だけ有効にする

Git と Node.js 24.12 以降を使います。外部パッケージのインストールは不要です。リポジトリ直下で実行します。

```sh
node scripts/check-public-data.mjs install
git config --local --get core.hooksPath
```

出力が `.githooks` なら有効です。クローンだけでは有効になりません。独自フックがすでにある場合は自動変更を中止します。既存のフックから [.githooks](../.githooks) の各コマンドを呼び、失敗時には操作を止めてください。Git の登録名とメールアドレスは公開できるものにし、メールは GitHub の noreply アドレスを使います。

| タイミング | 確認する対象 |
| --- | --- |
| `pre-commit` | インデックス全体のパス、種類、内容と Git の登録情報、ブランチ名。部分的にステージした状態でも、実際にコミットするバイト列を読みます。 |
| `pre-merge-commit` | Git が自動マージでコミットを作る直前のインデックス。競合解消後の手動コミットは `pre-commit` が確認します。早送りマージではこのフックは動きません。 |
| `commit-msg` | メッセージ本文、作成者、コミットした人、ブランチ名。 |
| `pre-push` | 送信先の参照名、タグ、送信する先端のツリー、検査済みの基準点でカバーされていない履歴。途中で追加して削除したファイルと、取り込んだ枝の履歴も含めます。 |
| GitHub の PR とマージキュー | [Public data check](../.github/workflows/public-data.yml) が仮マージのツリー、対象コミット、参照名と PR のタイトル・本文を確認します。ベースブランチの規則で先に検査し、変更後の規則でも検査と試験を実施します。導入前の初期コミット `dfceec5` だけはベース側に検査プログラムがないため、変更後の検査と試験のみ実行します。 |
| GitHub への push | 全ブランチとタグで実際の先端と変更履歴を検査します。マージ後の `main` も対象です。 |

GitHub Actions で検出する時点では内容はすでに GitHub に送信されています。フックを省略する操作や UI からの書き込みに注意し、PR の本文や添付画像も送信前に確認してください。Git の管理外にあるファイルは検査しません。

## 手元で再検査する

```sh
node scripts/check-public-data.mjs staged
node scripts/check-public-data.mjs tree HEAD
node scripts/check-public-data.mjs all-history
node --test tests/public-data.test.mjs
```

上から順に、インデックス、現在のコミット、全履歴、合成データを使う検査プログラムの試験です。全履歴検査は `HEAD`、ローカルブランチ、リモート追跡ブランチ、タグから到達できるコミットを確認します。履歴不足や読み取り失敗が起きた場合は停止します。

[検出規則](../scripts/public-data-rules.mjs) は環境固有のパス、代表的な鍵やトークン、認証情報を含む URL、クラウド識別子、Azure のリソースホスト、メールアドレスや IP アドレスなどを対象にしています。既存の公開画像・動画・音声はパスと SHA-256 が一致するものに限定します。未確認のバイナリー、シンボリックリンク、通常の 4 MiB を超えるファイルは止めます。すでに公開している動画のうち 1 件は 4 MiB を超えています。

既存のテスト用データ、公開されている Azure の価格メーター ID、予約範囲と設定例は、[ファイル別の一覧](../scripts/public-data-examples.json) で照合します。各ファイルについて規則ごとに一致した行を出現順に LF で連結し、その SHA-256 を比較します。変更を伴う例外は、該当する全行の用途と出所を確認してレビューしてください。新しい例外が必要な場合は、先に規則変更だけをレビューして `main` に反映し、ベース側の検査でもその例が通ることを確認します。

固有名詞などを追加する場合は、1 行に 1 語ずつ記した UTF-8 ファイルを保護された場所に作り、環境変数 `VIVANT_PRIVATE_TERMS_FILE` にパスを指定します。辞書はリポジトリの外または `.local/` に保管し、共有しません。辞書を指定すると履歴全体を再検査します。

検出時は規則名、検査内の連番、行番号を表示します。ログに実値やパスを含めません。手元でステージした差分と履歴を調べ、公開前に内容を修正してください。すでに公開された認証情報があれば、管理担当者に知らせて失効と再発行を進めます。機械検査だけでは機微な文脈や画像の表示内容までは判断できません。

## GitHub でマージと監査タグを保護する

[Rulesets](https://github.com/hrkd83/vivant/settings/rules) で以下の設定をインポートし、対象と権限を照合して `Active` にします。設定ファイルの追加だけでは GitHub 上のルールは有効になりません。

| 対象 | 設定 |
| --- | --- |
| [main](../.github/rulesets/main.json) | PR を必須とし、最新の `main` を取り込んだ状態で GitHub Actions の `Public data check` 成功を必須にします。 |
| [監査タグの作成](../.github/rulesets/checkpoint-creation.json) | `public-data-checkpoint-*` の作成は発行者に限定します。作成用のルールだけで発行者にバイパスを許可します。 |
| [監査タグの固定](../.github/rulesets/checkpoint-immutability.json) | 同じ対象の更新と削除を禁止し、バイパス許可は空欄にします。 |

検査の変更は [CODEOWNERS](../.github/CODEOWNERS) の担当者が確認します。必須レビューの設定は GitHub のルールセットで別途管理します。初回は同じ名前の既存タグがないか確認し、存在する場合は発行元と検査記録を照合してください。

## 検査済みのコミットと規則を対応付ける

タグ名は `public-data-checkpoint-<FULL_COMMIT_SHA>-<RULES_SHA256>` です。前半は公式 `main` で検査したコミット、後半は [実行プログラム](../scripts/check-public-data.mjs)、検出規則、公開例の一覧、[タグ検証処理](../scripts/public-data-checkpoint.mjs) の版を示します。注釈にはリポジトリ、`refs/heads/main`、規則の SHA-256 を記録します。

手元のタグは次の手順で確認できます。通常のクローンで取得済みなら再取得は不要です。

```sh
git fetch --no-tags https://github.com/hrkd83/vivant.git 'refs/tags/public-data-checkpoint-*:refs/tags/public-data-checkpoint-*'
git tag --list --merged HEAD 'public-data-checkpoint-*'
```

`pre-push` は現在の規則に合う注釈付きタグがある場合だけ、固定した公式リポジトリに HTTPS で照会します。注釈、タグのオブジェクト ID、公式 `main` との祖先関係を照合し、確認できたコミットとその祖先だけを再検査の対象から外します。照会不能、規則変更、非公開辞書の利用時は全履歴を検査します。手動の `all-history` は常に基準点を使わず検査します。

### 発行担当者の手順

1. PR をマージした後、公式 `main` とローカルの `main` を同期し、対象 SHA の push に対する `Public data check` が成功したことを確認します。
2. 公開用の Git 登録名とメールアドレス、タグの保護設定を確認し、以下を実行します。

```sh
git switch main
git pull --ff-only https://github.com/hrkd83/vivant.git main
git rev-parse HEAD
node scripts/check-public-data.mjs issue-checkpoint
```

3. 発行処理は履歴検査の前後で公式 `main` と規則を照合し、合格時にローカルの注釈付きタグを作ります。表示された名前を確認し、そのタグだけを公開します。

```powershell
$tag = '<表示されたタグ名>'
git push https://github.com/hrkd83/vivant.git "refs/tags/$tag"
```

## ライセンス

検査スクリプトと試験は [pi-po](https://github.com/hrkd83/pi-po) の MIT ライセンスのコードを VIVANT 向けに調整しています。

```text
MIT License

Copyright (c) 2026 pi-po contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
