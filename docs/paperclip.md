# 参考事例　Paperclipの画面とAI組織の運営手順

2026年12月16日　｜　[機能から得た設計上の教訓](paperclip-fit.md) · [Vivantのアーキテクチャ](architecture.md) · [会話の初期案](member-conversation.md)

**Paperclipは仕様を考えるための参考事例に限る。** 組織図、依頼、検査、決裁をどう見せるかを調べた。Vivantの製品と実行基盤は独自に設計・実装する。以下では公式画面の観察と、Vivantでの営業週報の例を分けて示す。

公開版 [v2026.1214.0](https://github.com/paperclipai/paperclip/releases/tag/v2026.1214.0) のコード、更新される公式操作ガイド、公式の画面11点を照合した。手元の一時インストールは空き容量不足で中止し、作成した一時ディレクトリを削除した。以下は画面の観察と操作手順の調査で、ログイン・社員作成・AI実行・本番運転は未検証。掲載の社名や金額は公式画面の例であり、導入実績や価格ではない。

## 1　実際の画面を仕事の順に見る

左端から Paperclip Community が公開する原寸の画面を開ける。ガイドの画像には従来のナビゲーションが残る。[現行の標準画面 Coordinator](https://docs.paperclip.ing/experimental/coordinator-workspace/) では Chat・Tasks・Inbox が主な入口。見当たらないページは More を開く。

| 公式の画面 | 画面で確認したもの | 画面から読み取れる業務上の使い方 |
|---|---|---|
| 01　[組織を作る](https://docs.paperclip.ing/user-guides/screenshots/dark/onboarding/new-company-modal-empty.png) | 段階表示、組織名の入力、Continue | 顧客組織を登録。部署は配下の社員と上司の関係で表す |
| 02　[社員の実行環境を選ぶ](https://docs.paperclip.ing/user-guides/screenshots/dark/agents/adapter-type-dropdown.png) | 名前の次に Claude Code、Codex、Cursor、Gemini CLI 等を選ぶ | 社員の名前や職務に加え、実行に必要な準備の状態も確認する |
| 03　[社員台帳](https://docs.paperclip.ing/user-guides/screenshots/dark/agents/list.png) | 名前・役職、running／idle／paused、実行方式、接続、既定モデル、検索と新規追加 | 役割と実行先を確認し、同じ職務を重複採用していないか見る |
| 04　[組織図](https://docs.paperclip.ing/user-guides/screenshots/dark/org/chart.png) | Adaを頂点とする3層の社員カード。線で直属関係を表示。リスト切替と拡大縮小あり | 上司が誰かを確認。委任の順番は別途タスク上で見る |
| 05　[承認一覧](https://docs.paperclip.ing/user-guides/screenshots/dark/approvals/approvals-list.png) | Pending／All、採用案と戦略案、依頼元、承認・却下・詳細 | AI社員が出した増員案を人が審査。承認待ちを業務の進行と区別 |
| 06　[採用案の詳細](https://docs.paperclip.ing/user-guides/screenshots/dark/approvals/hire-approval-detail.png) | 職種、肩書き、能力、実行方式、技能、コメント、Request revision | 分析担当に検査権限を兼ねさせていたら差し戻す |
| 07　[定例業務の詳細](https://docs.paperclip.ing/user-guides/screenshots/dark/routines/detail.png) | 稼働スイッチ、Run now、次回予定、直前結果、担当、履歴。左に起動条件・変数・配信設定 | 金曜18時の営業週報の実行予定と前回の結果を見比べる |
| 08　[仕事と子タスク](https://docs.paperclip.ing/user-guides/screenshots/dark/issues/list.png) | 状態アイコン、ID、更新時刻。親の下に複数の仕事を展開 | 同じ週の受付・集計・執筆・独立検査を1件の週報の下で追う |
| 09　[止まった仕事](https://docs.paperclip.ing/user-guides/screenshots/dark/issues/inbox-blocked.png) | Blocked、依存先の停滞と判断待ちの区分、解除担当欄、停止時間 | 原本不備はデータ管理者へ、週報の決裁は営業責任者へ返す |
| 10　[運用ダッシュボード](https://docs.paperclip.ing/user-guides/screenshots/dark/dashboard/dashboard-overview.png)・[費用の詳細](https://docs.paperclip.ing/user-guides/screenshots/dark/costs/overview.png) | 上段に直近の実行、中央に有効社員・仕掛中の仕事・月間費用・承認待ち、下段に履歴と成功率。費用画面には期間切替と社員別内訳 | 異常時だけ該当実行に降りる。Vivantでは採用された週報の件数と人の確認時間を加える |

画像は公式の原本へリンクした。ガイド本文と画像の[利用条件](https://github.com/paperclipai/paperclip-docs/blob/main/LICENSE)は本体コードのMITと異なる。Vivantの製品素材には含めない。

## 2　Paperclipの組織作成画面から分かること

### 会社と人を決める

初回は組織名、最初の社員、実行環境の接続、最初の会話と進む。会社の目標は後から設定できる。既存環境に加える場合は組織切替の Create organization を使う。[組織作成ガイド](https://docs.paperclip.ing/guides/getting-started/your-first-company/)・[初回の会話](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/doc/onboarding-chat.md#L1-L28)

Vivantでは顧客ごとに組織を分け、経営者の窓口を[AI連絡官のハヤト](organization.md)にする。人の管理者が初回配属、予算上限、停止復旧を担当する。委任済みの業務の中では日次会議で改善し、[業務や部門をまたぐ再編](board.md#portfolio)は週次会議でボード全員が賛成した案を人が決裁する。

### 登録経路による最初の役職の違い

| 入口 | 12月14日版の挙動 | Vivantの設計への示唆 |
|---|---|---|
| 初回ウィザード | 役割は general、名前候補は Chief of staff。初号の採用に承認が発生した場合はウィザード内で承認する。[初期値](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/ui/src/lib/onboarding-agent-role.ts#L9-L19)・[作成処理](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/ui/src/components/OnboardingWizard.tsx#L3061-L3089) | 経営者の窓口を先に決め、本番の配属とデータ権限は別に審査する |
| Agents の New agent | 既存0人のときはCEO。既存ありなら general で、現役CEOがいれば直属にする。[手動作成処理](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/ui/src/components/new-agent/NewAgentSetup.tsx#L625-L633) | 役職・上司・権限は毎回明示。一般の「最初はCEO」という説明を全経路に適用しない |

Paperclipには[組織ごとの採用承認設定](https://docs.paperclip.ing/how-to/handle-board-approvals-for-hires/)がある。[会社テーブルの既定値](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/packages/db/src/schema/companies.ts#L30-L32)はオフ。社員登録と本番稼働許可を別々に扱う。

### 直属の上司と仕事の担当者

[Agents → Profile の Reports to](https://docs.paperclip.ing/guides/org/org-structure/) で直属関係を作り、Agents の Org chart で確認する。別途、目的、参照範囲、技能、成果物の条件、費用上限を設定する。社員が待機中でも職務と過去の仕事への参照は残る。

Paperclipには[チームの定義例](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/packages/teams-catalog/catalog/bundled/company-defaults/core-exec-team/TEAM.md)がある。[公式ガイド](https://docs.paperclip.ing/guides/org/team-catalog/)には画面の説明がある一方、[調査版の機能表](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/maps/feature-map/teams.md#L22-L30)では最上位のチーム画面は未登録とされている。公開資料と版ごとの実装状況には差がある。

### Vivantの初期設計例　営業分析部

営業週報を題材にした初期の編成例。部門長と担当者を含む9人のAI社員は配置転換できる。部門の外にいる専属AI秘書が人の依頼を担当者に伝える。実線は直属の関係、点線は会話や依頼を示す。

```mermaid
flowchart TB
  H[人の営業責任者] -.相談.-> S[専属AI秘書・固定]
  S -.依頼.-> M[水野　部門長]
  M --> B[柏木　事業担当]
  M --> F[原田　予算担当]
  M --> K[杉原　リスク担当]
  B --> C[早川　進行管理]
  K --> Q[真田　品質管理]
  C --> R[戸田　受付]
  C --> A[森川　分析]
  C --> W[白石　執筆]
  S -.会議に招待.-> Q
```

Vivantの組織図には現在の所属を、業務フローには案件ごとの分担を表示する。例えば定例週報では早川が進行し、原田は予算上の例外があるときに参加する。[旧試作](management-cockpit.html)では広報と脅威可視化も扱った。現行の[製品方針](platform.md)では、初回に秘書との会話から仕事を定義する。

## 3　Vivantで営業週報を運用する例

**秘書への依頼例**　「毎週月曜の会議に向けて、金曜の時点で前週から変わった案件と、私が確認すべきことを出して。顧客には連絡しないで」

1. **会話を仕事にする。** 秘書が締め時刻、対象、禁止事項を聞き、依頼者が確認した内容を進行管理の早川に渡す。相談そのものは本人の閲覧範囲に残す。
2. **予定を一つだけ作る。** 毎週金曜18時の日本時間で営業週報を登録し、締めごとの発行予定と実績を突き合わせる。未実行があれば人に知らせる。
3. **工程に分ける。** 週報1件に、戸田の原本検査、森川の差分計算、白石の草稿、真田の独立検査を紐付ける。上司や所属が変わっても必要な工程を追えるようにする。
4. **問題を解決できる人に返す。** D103が「800・千円」なら、戸田が受付を保留。原本管理者に「円単位で再提出」を依頼する。同じ原因で後続3工程が止まっても、人への依頼は1件。
5. **検査して確定する。** 修正版で進行中420万円と前週比−23.6％を再計算。真田が出所を独立確認する。原本の版、検査した原稿、営業責任者の決裁がそろった版を確定する。[期待する週報](../examples/weekly-sales/report.md)
6. **会話に返す。** 秘書は仕事の記録から、確定・保留・失敗を伝える。品質担当を交代しても、元の指摘と検査時の資料を後任がたどれるようにする。

### この例の参考になった機能

- **会話と委任**　Paperclipの[Agent Chat](https://docs.paperclip.ing/experimental/agent-chat/)には会話から仕事を渡す機能がある。[元の会話への完了報告](https://docs.paperclip.ing/experimental/agent-chat/#getting-results-back)には対象となる状態やセッションの条件がある。
- **仕事の単位**　[委任](https://docs.paperclip.ing/guides/org/delegation/)、[親子タスク](https://docs.paperclip.ing/guides/day-to-day/issues/)、[保留一覧](https://docs.paperclip.ing/guides/day-to-day/blocked-inbox/)の画面から、担当、着手条件、解除担当を区別する意義が分かる。
- **定例と検査**　[定例業務](https://docs.paperclip.ing/guides/projects-workflow/routines/)の既定は前回処理中の集約と未実行分のスキップ。[レビュー順](https://docs.paperclip.ing/guides/power/execution-policy/)と[品質確認](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/server/src/services/required-quality-review.ts#L44-L118)の仕組みもあるが、[定例業務からのタスク生成箇所](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/server/src/services/routines.ts#L1996-L2021)からは週報に必要な検査条件の自動付与までは確認できなかった。Vivantでは定例起動でも独立検査の完了を確定条件とする。

## 4　経営者が確認する頻度

| タイミング | Paperclipの参考機能 | Vivantで経営者に示す判断材料 |
|---|---|---|
| 毎朝 | [Dashboard](https://docs.paperclip.ing/guides/day-to-day/dashboard/)、Inbox、進行中の仕事 | 今日自分が決めること、期限前に起動しなかった業務、解除できる人 |
| 会議中 | チャット、担当と成果物、過去の実行 | 秘書が担当者と検査者を招き、両者の指摘を資料の元の行へ戻す |
| 金曜 | 定例業務の履歴、[承認](https://docs.paperclip.ing/guides/day-to-day/approvals/)、[Costs](https://docs.paperclip.ing/guides/day-to-day/costs/) | 実行成功と人による採用を分ける。再作業・音声・映像も含めた確定1件の費用 |
| 週次・月次 | [技能の試験と版管理](https://docs.paperclip.ing/guides/org/skills/#skill-studio)、[社員からの改善意見](https://docs.paperclip.ing/administration/agent-commentary/) | 提案を採用・却下・継続検証に分類し、[3ケース](../examples/weekly-sales/README.md)を再試験。担当と見直し日を決める |

[機能から得た設計上の教訓](paperclip-fit.md)と[Vivantのアーキテクチャ](architecture.md)も参照。
