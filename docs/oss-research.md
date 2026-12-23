# AI社員とAI組織の比較調査

2026年12月16日　｜　[NEC事例](nec-research.md) · [VIVANTの技術設計](architecture.md) · [製品仕様](product-spec.md) · [追加仕様案と試験 v0.2](product-extensions.md)

## 公開事例から得た設計上の示唆

**調査の位置づけ**　NEC、Paperclip、AnimaWorks、OpenClawをはじめとする掲載事例は仕様の参考に限る。[現在の製品方針](platform.md)では組織の編成、エージェント実行、承認、記憶、秘書との会話をVIVANTが担う。以下は調査時点の提案を含む。

**調査時の旧案**　部門をひな型にして他社に配布する構想は撤回した。以下の観点は依頼ごとの受入試験に生かす。 導入先のデータを使い、成果物を正しく仕上げること、問題があれば処理を止めて担当者に返すこと、問題がなければ不要な警告を出さないことを示す。

| 知りたいこと | 一番参考になるもの | VIVANTへの提案 |
|---|---|---|
| AIだけでどう運営するか | [NECの四層組織](https://jpn.nec.com/press/202608/20260810_01.html)と[運用監視](https://jpn.nec.com/press/202612/20261214_01.html) | 目標、委任、独立検査、振り返りを引き続き骨格にする |
| 同じ社員に来週も任せられるか | [AnimaWorks](https://github.com/xuiltul/animaworks/blob/v0.19.0/README_ja.md) | 社員の経験と業務の記録を分け、担当交代後も未完了の仕事や提案の採否を引き継げる |
| 普段どう頼むか | [OpenClaw](https://docs.openclaw.ai/concepts/multi-agent) | 専属AI秘書と話し、会話から仕事専用の表を開ける |
| 経営者がどこを見ればよいか | [Paperclip](https://github.com/paperclipai/paperclip/tree/v2026.1214.0) | 目標から個々の仕事まで追跡し、止まった仕事は解除できる人に届ける |
| どうやって部門を配るか | [Agent Companies](https://agentcompanies.io/specification)・[公開の会社定義例](https://github.com/paperclipai/companies/blob/main/agency-agents/COMPANY.md) | 当時はチーム単位の配布を検討。現行案では顧客の依頼から役割・手順・合格例をまとめる |
| どう育成・交代させるか | [GitHub Squad](https://github.github.com/squad/docs/concepts/your-team/)・[Agency Agents](https://github.com/msitarzewski/agency-agents/blob/main/sales/sales-pipeline-analyst.md) | 個人の経験と部門の決定を分け、職務ごとの失敗例を試験に足す |
| 人が異動したら誰が引き受けるか | [Microsoft Agent 365](https://learn.microsoft.com/ja-jp/microsoft-agent-365/guidance/agent-accountability) | 上司AI、業務の存廃を決める人、復旧できる人を台帳で区別する |

以下は公開資料と画面の観察。**太字の提案はVIVANT向けの判断**。OSSを導入しての性能比較や顧客間分離の実証は行っていない。リリース固定の資料と更新される公式ガイドを区別した。形式の仕様と企業製品はOSS本体と分けて扱う。

## 1　AnimaWorksで特に面白いのは、社員が自分で見つけた仕事の評価

主に[公開版 v0.19.0](https://github.com/xuiltul/animaworks/releases/tag/v0.19.0)を調査。社員が定期的に状況を見る仕組みは、VIVANTの金曜の週報作成に加えて、週の途中で起きた問題を拾うときに使える。

### 依頼を受ける前から、何を気にするかが決まっている

定期巡回には、起動の理由、前回以降の出来事、返事が来た待機案件、目標、自発的に始めた仕事の状況、人へ連絡できる残りの目安が渡る。結果は沈黙、下書き、通知、質問などに分けて記録する。自発的な仕事には通常の依頼と別の台帳があり、GitHubの採否などの外部結果や上長が評価する。本人は採点しない。通知残数は指示文にも表示される。これだけで厳格な送信制限を保証できるとは判断しない。[巡回の変更点](https://github.com/xuiltul/animaworks/blob/v0.19.0/CHANGELOG.md#L17-L18)・[評価と通知](https://github.com/xuiltul/animaworks/blob/v0.19.0/CHANGELOG.md#L33-L37)

**VIVANTの仕様案**　 営業分析担当の森川に「前回と比べて新しく期限を超えた案件だけを拾う」と任せる。D103が既に確認待ちなら前の依頼に追記。提案の採否、作業に要した費用、不要だった通知を記録し、実際に使われたかで振り返る。何も変わらなければ無通知で完了する。部門の障害や必須の承認依頼は別経路で必ず表示する。

### 役割と人物像、記憶と正式手順を分ける

名前や人物像、業務指示、稼働設定、許可操作を別ファイルで管理している。記憶にも、出来事、知識、手順、時点を持つ事実がある。[社員の定義](https://github.com/xuiltul/animaworks/blob/v0.19.0/docs/ja/architecture/anima-files.md#L7-L31)・[記憶の設計](https://github.com/xuiltul/animaworks/blob/v0.19.0/docs/ja/memory/index.md#L5-L33)

重要な変更がある。11月29日の版は、夜間に既存の知識や手順を書き換える処理、問題の解決から自動で手順化する処理、技能の自動学習などを削除した。この版では日次要約や事実抽出は残っている。開発版の未公開欄にはさらに自動抽出や想起の削減が記載されている。[リリース時の変更](https://github.com/xuiltul/animaworks/blob/v0.19.0/CHANGELOG.md#L10-L17)・[更新中の変更履歴](https://github.com/xuiltul/animaworks/blob/main/CHANGELOG.md)

**VIVANTの仕様案**　 社員の画面で「今回参照した事実」「今週限りの指示」「承認済みの部門手順」を区別する。社員は改善候補を出せる。部門手順に昇格するには、元の指摘、影響範囲、旧版との試験結果、人の承認をそろえる。規程と権限を記憶検索の成否に依存させない。

### 二人が関わっても仕事は一件

上司に参照、部下に実作業を置く。担当者には期限のある実行権を渡し、古い試行からの更新を拒否する。[タスクの仕様](https://github.com/xuiltul/animaworks/blob/v0.19.0/docs/ja/architecture/tasks.md#L5-L13)・[更新時の実装](https://github.com/xuiltul/animaworks/blob/v0.19.0/core/tasks/board/tasks.py#L399-L410)

**VIVANTの仕様案**　 案件の保留中に担当を交代しても、部門長・受付・分析の画面は同じ仕事を開く。旧担当から遅れて返った結果は記録し、新しい版の成果物や承認対象を変えない。実際にかかった費用は残す。

### 公式画面を目視した結果

| 画面 | 読み取れる構成 | 使いたい点 |
|---|---|---|
| [ホーム](https://github.com/xuiltul/animaworks/blob/v0.19.0/docs/images/dashboard.png) | 組織ツリー、要対応の件数、モデル利用枠、最近の活動が縦に並ぶ | 管理者には残枠、業務責任者には締切と要対応を先に出す |
| [社員との会話](https://github.com/xuiltul/animaworks/blob/v0.19.0/docs/images/chat-memory.png) | 左に社員、中央に会話。社員間の4件が1行に畳まれ、承認・却下・コメント、引用返信、添付の成果物が続く | 通常は窓口の要約を表示。展開すると担当間の受渡し、元表、対象版へ戻れる |
| [社員の記憶](https://github.com/xuiltul/animaworks/blob/v0.19.0/docs/images/memory-popover.png) | 人・話題の相関図と、状態、記憶ファイル、日記、活動、定期作業の切替 | 最初に「どの知識を使ったか」を表示。相関図やアバターは後で評価する |

**所属と閲覧範囲**　 会社未所属の社員は会社分離を受けないと[運用資料](https://github.com/xuiltul/animaworks/blob/v0.19.0/docs/ja/operations/company.md#L5-L17)にある。VIVANTでは所属のない本番社員を作れないようにする。モデルや外見を変えても権限は引き継ぎ条件に従う。

## 2　OpenClawでまねたいのは、会話から専用の仕事場ができる体験

参照版は [v2026.12.12](https://github.com/openclaw/openclaw/releases/tag/v2026.12.12)。公式資料に実際のチーム編成例がある。

### ダッシュボードの映像を読む

[公式ガイド](https://docs.openclaw.ai/web/dashboards)に掲載の動画で、次の場面をプレイヤー上で目視した。時刻は動画内の位置。作成所要時間の計測には使っていない。

| 場面 | 映像で確認したこと | 営業会議への置き換え |
|---|---|---|
| [0分50秒](https://www.youtube.com/watch?v=gHyBueWideg&t=50s) | リリースに関連する課題をテーマ別にまとめる依頼が会話に表示される | 「今週、私が確認すべき案件だけ出して」 |
| [1分02秒](https://www.youtube.com/watch?v=gHyBueWideg&t=62s) | 会話の中に集計、検索、分類された一覧と課題番号が現れる | 確認対象、期限、担当者、元表の行をひとまとまりにする |
| [1分15秒](https://www.youtube.com/watch?v=gHyBueWideg&t=75s) | ダッシュボード表示に切り替わり、197件の参照課題と10テーマなどの集計が見える | 案件数と警告数を別表示。会議では一覧を広く使う |
| [1分28秒](https://www.youtube.com/watch?v=gHyBueWideg&t=88s)・[1分40秒](https://www.youtube.com/watch?v=gHyBueWideg&t=100s) | 左に一覧、右に会話と出典・作成結果。上部に表示の切替がある | 一覧を見たまま集計根拠を質問し、その仕事に戻る |

**VIVANTの仕様案**　 「毎週ここに固定」を用意し、表示条件、参照する業務、承認版、更新日、閲覧権を保持する。入力不足時は前週の値に日付と「今週は保留」を付ける。初期版では承認済みの表・集計・根拠の部品から選ぶ。任意のプログラムを生成して本番画面に常設する機能は保留する。[スレッド単位の保存仕様](https://github.com/openclaw/openclaw/blob/v2026.12.12/docs/web/dashboards.md)

### 役割、実行、再開を切り分ける

| 確認した仕組み | VIVANTでの扱い |
|---|---|
| [チームの初期編成](https://github.com/openclaw/openclaw/blob/v2026.12.12/docs/concepts/multi-agent.md#team-preset)は調整・調査・執筆・レビューの4役。専門役が成果物と証拠を調整役に戻す。[レビュアーの定義例](https://github.com/openclaw/openclaw/blob/v2026.12.12/docs/reference/templates/roles/reviewer/CLAW.md)もある | 経営者の窓口は専属AI秘書。営業週報の例では早川が進行し、9体のうち処理に必要な役だけが起動。重要な例外は部門長、改善会議は役員へ |
| [代理業務の設計指針](https://docs.openclaw.ai/concepts/delegate-architecture)は独自の識別情報を持つ代理人を想定し、読取・草稿から代理送信、自律運用へ段階を分ける | 誰の依頼で、どの社員が、いつまで、何をできるかを表示。初版は引き続き外部送信なし |
| OpenClawの関連ツール[Lobster](https://docs.openclaw.ai/tools/lobster)は承認や追加入力の待ち状態を保存し、途中から続けられる。[再開時の権限](https://github.com/openclaw/openclaw/blob/v2026.12.12/docs/gateway/security/trust-model.md)にも元の依頼者の範囲と最新の制限が関わる | 待機中はAIを占有しない。返信時に当初の委任、現在の権限、版、予算、停止を照合。入力変更の影響を受ける工程を再実行 |
| [Knowledgeプラグイン](https://docs.openclaw.ai/plugins/knowledge/corrections)は訂正・撤回・置換の履歴と依存先を扱う。直接の変更はエージェント側の操作 | 元表の訂正で影響を受ける週報、手順、固定表示を列挙し、再検査する。訂正とデータ削除の要求は別に扱う |

**会社ごとの分離**　[OpenClawの公式資料](https://docs.openclaw.ai/gateway/security/trust-model)は1 Gatewayにつき相互に信頼する1グループを想定する。VIVANTでは会社ごとに業務データや利用可能な操作を区別し、各工程の担当者には許可された範囲の資料だけを渡す。

## 3　Paperclipはパッケージ製品として最も近い比較対象

[本体 v2026.1214.0](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/README.md)では、目標、組織図、仕事の割当、予算、承認、技能の評価と履歴、異なる実行環境の管理を一つにまとめている。職種や会話の提供だけではVIVANTの違いが伝わりにくい。以下は更新型の公式ガイドに基づく。

### 止まった仕事を「誰の番か」で返す

[公式の保留画面](https://docs.paperclip.ing/user-guides/screenshots/dark/issues/inbox-blocked.png)を目視すると、一覧の各行に原因、担当欄、仕事の番号、止まっている時間が並ぶ。[保留一覧の仕様](https://docs.paperclip.ing/guides/day-to-day/blocked-inbox/)では、止めるときに解除する人・AI・ボードと必要な行動を特定する。失敗が原因で保留が生じた場合は重複する通知をまとめる。

**VIVANTの仕様案**　 営業週報の受付はAIの戸田。金額の単位を訂正できるのは顧客側の原本管理者。修正版の後に週報を承認するのは営業責任者。この3人は同じ仕事を見ても、使えるボタンが違う。経営者は今どの判断だけが自分の番かを確認できる。

### うまくいった組織を次の会社へ配る

[会社のエクスポートとインポート](https://docs.paperclip.ing/guides/power/export-import/)は、取り込む前に作成・改名・無視・置換を確認できる。画面では取り込んだ社員と定期作業を停止状態にする設定が初期選択。秘密値、承認、費用履歴、活動履歴は書き出し対象から外れる。一方、画面上では仕事や添付を含める設定も最初から選ばれる。CLIの既定範囲とは異なる。

**調査時の旧案（撤回）**　顧客の移行用バックアップと、他社に配るひな型を別機能にする。ひな型は空から許可項目だけを詰める。顧客由来の仕事や添付を持ち込まない。初回導入と更新で同じ差分画面を使い、現地で編集した役の上書きを防ぐ。

### 部門と社員の定義をどう分けるか

- **部門単位。** [Agent Companiesの形式](https://github.com/agentcompanies/agentcompanies/blob/main/specification.mdx)は、会社・チーム・社員・プロジェクト・仕事・技能の定義を分ける。[Paperclipの公開カタログ](https://github.com/paperclipai/companies)と[個別の会社定義](https://github.com/paperclipai/companies/blob/main/agency-agents/COMPANY.md)まで確認した。会社定義には目標、出所、参照コミット、ライセンスの情報がある。公開例は `agentcompanies/v1`、[本体同梱の資料](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/docs/companies/companies-spec.md)は `v1-draft` と記す。
- **社員単位。** [AnimaWorksの更新履歴](https://github.com/xuiltul/animaworks/blob/v0.19.0/CHANGELOG.md#L130-L139)にはOpenClaw形式での書出しと同名ファイルの取込みがある。[OpenClawのテンプレート](https://docs.openclaw.ai/concepts/agents-and-templates)は指示、技能、必要な接続、定期実行などを含め、記憶・会話・認証情報を除外する。AIが草案を作り人が内容を見て公開できる。本文の固有情報は人も確認する必要がある。
- **調査時のVIVANTのひな型案（撤回）**　職務・上長・入力・必要な技能をVIVANTの独自形式で定義する。配布用のひな型には顧客固有の資格情報、接続、起動予約、権限設定を含めない。顧客側が検査役とデータ範囲を設定して試運転する。配布版の出所と差分は保持する。

## 4　補う価値のある三つの事例

| 出所 | 具体的な発見 | 採る点と制限 |
|---|---|---|
| GitHub Squadの[担当決めとレビュー](https://github.github.com/squad/docs/concepts/your-team/)・[実装区分](https://github.github.com/squad/docs/reference/host-feature-matrix/)・[記憶と決定](https://github.github.com/squad/docs/concepts/memory-and-knowledge/) | 指名、担当領域、技能の順に候補を探す。却下時の作成者交代は調整役への指示で運用。個別の経験と共有決定を分け、記録役が候補を整理する | 先に権限と独立検査の条件を満たす人選に絞る。同じ理由の再失敗は別担当へ。候補なしなら人に返す。原本の誤りは担当交代で解決しない |
| Agency Agentsの[営業案件分析担当](https://github.com/msitarzewski/agency-agents/blob/main/sales/sales-pipeline-analyst.md) | データの欠損、商談段階の滞在、活動の兆候、予測の前提を扱う。一方で必ず介入対象を見つけようとする人物設定がある | 日付から確認できる事実を優先。2週の案件表だけで顧客の未返信や失注確率を断定しない。**警告ゼロでも合格**とする例を同梱する |
| Microsoft Agent 365の[責任分担](https://learn.microsoft.com/ja-jp/microsoft-agent-365/guidance/agent-accountability) | 業務目的と存続を引き受けるスポンサー、設定や復旧を扱う所有者、組織上の所属を示すマネージャーを区別する | 上司AIに加え、社内の業務責任者と技術管理者を表示。責任者が異動したときは後任の受諾まで本番の新規実行を保留する |

## 5　VIVANTの独自仕様に反映すること

| 対象 | VIVANTの仕様 |
|---|---|
| 担当者が替わっても残る記録 | 顧客ごとの委任範囲、版と承認、保留の解除条件、評価用データ、費用と改善提案の採否を業務に紐付ける。[組織再編の設計](organization.md) |
| 業務の定義 | 任意の依頼から情報源、権限、手順を聞き取り、導入先で試運転する。[業務定義の設計](aquarium.md#template-design) |
| 案件の進行 | 一つの業務に対する予約、担当、決裁を一元管理する。保留中は誰のどの操作が必要かを示す。[追加仕様](product-extensions.md) |
| 引き継ぎ | 資料、対話、操作の実演から工程ごとの判断条件を整理する。業務の習熟度と本番運用の判断を分ける。[移管の承認ルール](handover.md#transfer-approval) |

公開事例の画面、コード、職務文面、実行環境をVIVANTに組み込まない。実装の構成は[VIVANTの技術設計](architecture.md)を参照。
