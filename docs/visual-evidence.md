# 映像で見るNECのAI組織とダッシュボード

2026年12月16日調査　｜　[調査メモ](nec-research.md) · [図解](diagrams.html) · [Vivantの画面案](cockpit.html) · [仕様](product-spec.md)

**最初の3カ所。** [名簿を見る（8:00）](https://www.youtube.com/watch?v=RyaiJ5eVm24&t=480s) → [仕事を追う（11:52）](https://www.youtube.com/watch?v=RyaiJ5eVm24&t=712s) → [人が判断を求められる場所を見る（6:48）](https://www.youtube.com/watch?v=WwS7b9iPIuw&t=408s)。最後の場面は[公式の原寸デモ](https://jpn.nec.com/press/202612/images/1401-04.png)と並べると読める項目が増える。

YouTube 5本の日本語自動字幕を調べ、下記の該当場面をブラウザで再生・一時停止して目視した。長尺番組はAI組織に関する部分を選んで確認した。時刻は確認箇所の目安。「映像」は画面や図から読めた内容、「説明」は発言の字幕を要約した内容。名前や数字は可能な限り画面と発表資料を優先した。番組で画面が切り替わる順序から実物のクリック経路は断定できない。最後の列はすべて当方の製品提案。

<a id="vivant-workforce"></a>

## 2026年12月17日　Vivantのローカル版に反映したこと

[NEC公式のワークフロア](https://jpn.nec.com/press/202612/images/1401-04.png)と[コントロールタワー](https://jpn.nec.com/press/202612/images/1401-03.png)を比較し、経営者のホームには人の判断と仕事の進行を同時に見られるワークフロアの構成を採用した。[AI Watchの会場映像の6分40秒から6分53秒](https://www.youtube.com/watch?v=WwS7b9iPIuw&t=400s)では、六角形の強調が移っても、右の依頼と記録、下の時間軸は残る。[冒頭11秒](https://www.youtube.com/watch?v=WwS7b9iPIuw&t=11s)では担当者同士の関係、会話、工程が横に並ぶ。

[ローカル版の初期画面](assets/vivant-workforce.png)は未委託の状態。上段は台帳から計算できる4指標に絞った。中央は仕事を委託すると業務別の配置に切り替わる。Vivantは工程ごとに担当を生成・回収するため、マスは担当の設計を示し、実際に生成された担当だけを稼働数に含める。表示を切り替えても選択中の工程と指示が残る。右は専属秘書、要対応、設計中、履歴。要対応には承認可能な設計案と承認後の接続切れが並ぶ。下段は日本時間で当日に保存された成果物を1実行1件で集計する。推定の費用や削減時間、デモの社員や業務は登録しない。

## 1　公式発表の原図を読む

| 原図 | 見えるもの | Vivantでの使い方 |
| --- | --- | --- |
| [8月　組織の境界](https://jpn.nec.com/press/202608/images/1001-03.png) | 左にAI側、右に人の組織。境界にレポートと可視化。人は方針、判断、評価、環境整備を担う | 人をAI組織の人数に混ぜず、責任者と依頼先を常に示す |
| [8月　統合マネジメント](https://jpn.nec.com/press/202608/images/1001-04.png)・[別紙](https://jpn.nec.com/press/202608/images/1001-01-01.pdf#page=2) | 暗色の横長画面。上段にタブと稼働指標、左下に構成・推移、中央と右に費用や利用量の横棒 | 全体を見てから、どの仕事や担当が費用増につながったかを調べる |
| [10月　1日の仕事](https://jpn.nec.com/corporateblog/202610/images/03_img01.jpg)・[評価の周期](https://jpn.nec.com/corporateblog/202610/images/03_img02.jpg) | 日中の時刻別の担当と、週次・月次の振り返り。検査側が学ぶ作業も独立 | 実行前に予定を置く。未着手や未評価も表示対象に含める |
| [12月　AI・Workforceコントロールタワー](https://jpn.nec.com/press/202612/images/1401-03.png) | 稼働数・予算と日次費用、費用効率／実行成功率／出力精度の異常・警告・良好、申請・滞留。中央にマシン別負荷と停止画面への導線。下に要対応社員とプロジェクト一覧 | 運用者向け。問題のある社員・業務から原因、影響範囲、停止操作へ。管理権限と閲覧権限を分離 |
| [12月　AIワークフロア](https://jpn.nec.com/press/202612/images/1401-04.png) | 上段6指標、中央に六角形の社員マップ、右に人の対応待ちと履歴、下に時間別グラフ。1マス1体、上点は管理役、小マスは子。枠・塗りで閲覧とフィードバックを区別 | 業務責任者向け。全体を眺めた後、担当者や案件に絞って人が次に決めることを示す |

どちらの12月画面も[公式発表のデモ画像](https://jpn.nec.com/press/202612/20261214_01.html)。ワークフロアの「本日稼働 221/237」とコントロールタワーの「230/238」は異なる表示例。集計時点と分母が異なり得る。これらを実績として足したり、社員数の推移に使ったりしない。

### 画面をまたぐ経路（本調査での再構成）

```mermaid
flowchart LR
  A[AI社員名簿] --> B[社員の職務と実績]
  F[業務フロア] --> B
  F --> Q[人への依頼]
  B --> R[特定の仕事の記録]
  R --> O[成果物と根拠]
  O --> Q
  Q --> D{人の判断}
  D -->|承認| Y[社内で確定]
  D -->|差し戻し| R
  T[運用管理] -->|異常の調査| R
  T -->|事故の拡大を防ぐ| X[対象を停止]
```

## 2　動画別の観察記録

### V1　[NEC公式｜人と共創する全員AIの自律型組織](https://www.youtube.com/watch?v=GIjPgEHKwBU)　1分16秒

[NECの紹介ページ](https://group.nec/jp/ja/solutions/nec-blustellar/client-zero/ai-workforce/)が案内する9月説明会の映像。

| 場面 | 映像と説明 | 反映 |
| --- | --- | --- |
| [0:12](https://www.youtube.com/watch?v=GIjPgEHKwBU&t=12s)・[0:16](https://www.youtube.com/watch?v=GIjPgEHKwBU&t=16s) | 投影された暗色の全体管理画面と、白地に複数列の社員カード。一覧で業務を選別できる程度の説明 | 常時監視と社員検索は異なる表示密度にする |
| [0:29](https://www.youtube.com/watch?v=GIjPgEHKwBU&t=29s)・[0:37](https://www.youtube.com/watch?v=GIjPgEHKwBU&t=37s) | 橋渡 結が会見で質問に応答。トークン単価の変動と、費用に応じたモデル選択が課題として出る | 原価に単価の版と利用量を残す。自動最適化の実装済み証拠には使わない |
| [0:47](https://www.youtube.com/watch?v=GIjPgEHKwBU&t=47s) | 1on1の記録。前回の課題、権限の曖昧さ、集計失敗、原本からの復旧、手順の変更が同じ対話に現れる | 面談記録を障害番号と次回の検査に結ぶ |

### V2　[AI Watch｜NECのAI自律型組織のイメージ](https://www.youtube.com/watch?v=5slHZpafca4)　2分32秒

[9月9日の取材記事](https://ai.watch.impress.co.jp/docs/news/2139622.html)。会場投影のため、小さい数値の判読より構成を優先した。

| 場面 | 映像と説明 | 反映 |
| --- | --- | --- |
| [0:18](https://www.youtube.com/watch?v=5slHZpafca4&t=18s)・[0:45](https://www.youtube.com/watch?v=5slHZpafca4&t=45s) | 横帯で四層を表示。社員カードには名前、担当、仕事内容、実行時刻・頻度、英字の識別文字列 | 社員を担当業務と次回稼働から探せるようにする |
| [1:01](https://www.youtube.com/watch?v=5slHZpafca4&t=61s) | 暗色の日報。上に当日の要約、下に稼働、役員別の報告、要約が並ぶ | 未実行、遅延、検査落ちを別分類にする |
| [1:31](https://www.youtube.com/watch?v=5slHZpafca4&t=91s) | 左に相互反論の記録。右に役員別の判定・理由と総合判定 | 異論と承認条件を要約から開けるようにする |
| [1:46](https://www.youtube.com/watch?v=5slHZpafca4&t=106s)・[2:17](https://www.youtube.com/watch?v=5slHZpafca4&t=137s) | サーベイの横棒に回答の例。続いて構成比と費用・利用量の内訳画面 | 集計値から原文、対策、担当者へ移動する |

### V3　[NewsPicks OFFRECO.GO｜NEC訪問回](https://www.youtube.com/watch?v=JZa0BRwUDw0&t=1051s)　42分23秒のうちAI部門を中心に確認

NEC提供の番組。取材先の運用説明として扱う。

| 場面 | 映像と説明 | 反映 |
| --- | --- | --- |
| [18:11](https://www.youtube.com/watch?v=JZa0BRwUDw0&t=1091s)・[18:56](https://www.youtube.com/watch?v=JZa0BRwUDw0&t=1136s) | 濃い青の部門長カードと、淡色の財務担当カード。後者は集計から納品までの担当範囲、月1回の実行時刻まで記載 | 役職名と同時に「何をいつまでに渡す人か」を1文で示す |
| [19:01](https://www.youtube.com/watch?v=JZa0BRwUDw0&t=1141s)・[20:54](https://www.youtube.com/watch?v=JZa0BRwUDw0&t=1254s) | 説明では月例の業績予測と、来訪者向けの個別動画を例示 | 定期業務と単発依頼の共通基盤を作り、検査だけを成果物の種類ごとに変える |
| [22:30](https://www.youtube.com/watch?v=JZa0BRwUDw0&t=1350s) | 人間側に求める項目に継続週数の表示。トークン利用量を把握できないという指摘や規程の問題が続いている | 再発のたびに新しい依頼を作ると滞留が隠れる。初出日と再発数を保持 |

### V4　[THINKpod｜やさしいAI・NEC取材](https://www.youtube.com/watch?v=RyaiJ5eVm24)　41分50秒のうち社員・会議・分析・評価を中心に確認

| 場面 | 映像と説明 | 反映 |
| --- | --- | --- |
| [8:00](https://www.youtube.com/watch?v=RyaiJ5eVm24&t=480s) | 上に部門長、下に役員5枠とマネージャー。顔、名前、役職の略称、職務、紹介の再生、階層フィルター、日英切替 | 一覧と社員詳細を分ける。初版は職務・権限・実績の確認を優先 |
| [11:52](https://www.youtube.com/watch?v=RyaiJ5eVm24&t=712s) | CFO向け業務。上にタスク操作・進捗・通信・出力チェック。左に担当の関係、中央に段階別のやり取り、右に実行工程と成果物。データ特定の工程が強調される | 同じ実行IDと工程番号で3列を連動。工程を選ぶと担当と根拠が変わる |
| [12:33](https://www.youtube.com/watch?v=RyaiJ5eVm24&t=753s) | 同じ構成で役員会を表示。財務担当が強調され、人事・リスク・戦略などの発言が並ぶ。再生と速度の表示あり | 役員会も同じ記録画面で再現。再生と実際の業務再実行を区別する |
| [13:59](https://www.youtube.com/watch?v=RyaiJ5eVm24&t=839s) | デモ用の表に数値と説明が並ぶ。字幕で営業管理情報や外部データを使った予測を説明 | 数値、観察事実、推測、判断事項は別の欄に置く |
| [19:03](https://www.youtube.com/watch?v=RyaiJ5eVm24&t=1143s)・[19:53](https://www.youtube.com/watch?v=RyaiJ5eVm24&t=1193s) | 3×3の評価表に社員別の点と変更ラベル。配置転換の面談記録には過去の経緯、役割との適合、評価・面談履歴がある | 評点単独で人事変更を実行させず、証拠と変更理由を提示する |
| [23:04](https://www.youtube.com/watch?v=RyaiJ5eVm24&t=1384s)・[24:09](https://www.youtube.com/watch?v=RyaiJ5eVm24&t=1449s) | 24問のスコア順の横棒、集団フィルター、前回比較。人への要求一覧には、回答者、継続・新規、本文が見える | 選択した対象と回答数を表示。人への要求は費用と必要権限を付けて担当者に渡す |

### V5　[AI Watch｜12月のプレゼンテーション](https://www.youtube.com/watch?v=WwS7b9iPIuw)　8分12秒

[12月14日の取材記事](https://ai.watch.impress.co.jp/docs/news/2164602.html)。前半には投影したスライドとデモ、後半にはAIOCの見学場面が含まれる。

| 場面 | 映像と説明 | 反映 |
| --- | --- | --- |
| [0:06](https://www.youtube.com/watch?v=WwS7b9iPIuw&t=6s) | 左に参加AI、中央に会話、右に段階と出力。THINKpodの業務画面と同じ構図 | 部署が違っても追跡操作を統一 |
| [1:39](https://www.youtube.com/watch?v=WwS7b9iPIuw&t=99s) | 資料を左、レビュアーのコメントを右に置き、1ページの修正を8回やり取りした例 | ページ・指摘・変更差分・承認版を結ぶ |
| [2:12](https://www.youtube.com/watch?v=WwS7b9iPIuw&t=132s) | 汎用の図表ルールと月限定の呼称に異なる扱い。再利用の度合いを段階表示 | 知識に適用範囲、期限、由来、取消手段を持たせる |
| [4:55](https://www.youtube.com/watch?v=WwS7b9iPIuw&t=295s)・[5:24](https://www.youtube.com/watch?v=WwS7b9iPIuw&t=324s) | 担当専門家の待ち行列の図から、AIによる聞き取りのチャットへ | 部門作成の最初に業務目的を受け取り、不足項目を追加質問する |
| [6:48](https://www.youtube.com/watch?v=WwS7b9iPIuw&t=408s)・[7:00](https://www.youtube.com/watch?v=WwS7b9iPIuw&t=420s) | 大型画面の六角形マップと人の判断待ち、隣に部門長のアバター。字幕では待ち件数を尋ね、20件との回答 | AI部門長に聞いた件数と一覧の絞り込みに同じ集計を使う。映像の数値はデモの一時点 |

## 3　画面設計上の結論

同じ「ダッシュボード」に五つの問いがある。**誰がいるか**は組織図、**今何をしているか**は業務フロア、**どう作ったか**は工程記録、**どの判断を求めるか**は成果物と依頼、**どこに異常があるか**は運用管理で答える。Vivantの[操作できる画面案](cockpit.html)では、架空の営業週報を軸に各画面の関係を試せる。NECの映像や画像、実データは埋め込んでいない。
