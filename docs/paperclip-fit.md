# 参考事例　Paperclipの機能から得た設計上の教訓

2026年12月16日　｜　[公式画面と運営手順の調査](paperclip.md) · [Vivantのアーキテクチャ](architecture.md) · [製品仕様](product-spec.md) · [追加仕様案](product-extensions.md)

**Paperclipは仕様検討の参考事例に限る。** Vivantは組織、業務の実行、会話、承認、費用管理を独自に実装する。Paperclipのコード、API、データベース、実行環境への依存は設けない。

対象は[本体 v2026.1214.0](https://github.com/paperclipai/paperclip/releases/tag/v2026.1214.0)。以下は公開コードの静的調査と公式ガイドの確認に基づく。ガイドは随時更新される。本番導入、実機での通話、顧客間の分離試験、費用計測は未実施。認証情報や顧客データは使用していない。

## 1　観察した機能とVivantの要件

| 領域 | Paperclipで確認した機能 | Vivantが独自に管理する判断・記録 |
|---|---|---|
| 組織 | [社員ID、所属、役職、外見、上長、実行先、予算、権限](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/packages/db/src/schema/agents.ts#L20-L51) | 顧客ごとの部門と職務、専属AI秘書と担当者の区別、人物像・音声の版、業務責任者、配属試験 |
| 仕事 | [定期実行、外部からの起動、同時実行と未実行分の扱い](https://docs.paperclip.ing/guides/projects-workflow/routines/) | 業務の締め、元表の版、二重起動の防止、データ鮮度と検算。予約の管理元は業務ごとに一つにする |
| 会話 | [常設チャット、仕事への引継ぎ、結果の返却](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/maps/feature-map/agent-chat.md#L17-L42) | 誰が誰と話したか、閲覧範囲、会話のどの部分を仕事に渡すか。録音・映像・文字起こしの保持条件 |
| 品質 | [文書の版と作成者・実行ID](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/packages/db/src/schema/document_revisions.ts#L7-L27)、[人による必須レビュー](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/server/src/services/required-quality-review.ts#L81-L118) | 根拠行、集計式、検査担当の独立性、決裁する人、今どの週報が有効か |

### Vivantで依頼から確定までを追う

以下はVivantの業務処理の流れ。各処理は同じ顧客・業務・案件の識別子を使う。構成の詳細は[アーキテクチャ](architecture.md)にまとめる。

```mermaid
flowchart TD
  H[経営者・業務責任者] --> S[専属AI秘書との相談]
  S -->|確認した依頼| V[所属・委任範囲・停止状態・予算を確認]
  R[承認済みの定例予定] --> V
  V --> W[業務定義と現在の配置から担当を決定]
  W --> A[担当AIが実行し成果物の版を記録]
  A --> D[独立した検査担当が原典と照合]
  D -->|差し戻し| W
  D -->|検査済みの版| J[責任者の決裁と対象版を照合]
  J --> T[確定した成果物と根拠を記録]
  T --> U[経営コックピット・秘書による報告]
  V -->|保留理由と解除担当| U
```

[専属AI秘書だけを固定する方針](organization.md)に沿い、秘書と実務担当者の識別子を分ける。会話と業務依頼から、当時の配置、担当者、仕事、成果物の版をたどれるようにする。再編後の再送でも同じ依頼を照合し、二重起動を防ぐ。秘書が休止中でも定例業務や人による停止操作は継続できる。

## 2　独自設計で見落としやすい点

### 個別相談と会社の分離

[Agent Chatのガイド](https://docs.paperclip.ing/experimental/agent-chat/)では利用者と社員の組ごとに会話を持てる。一方、同僚が通常のタスク閲覧権で読める場合がある。Vivantの個別相談は本人限定で開始し、確定した要約と選択した資料だけを業務に渡す。原音声や映像は初期設定で保存しない。外部の音声サービス側の保持条件も利用前に確認する。

Paperclipの[認証仕様](https://docs.paperclip.ing/reference/api/authentication/)では、社員の所属組織、利用者の所属、管理者の権限によって閲覧範囲が異なる。[ローカル信頼モード](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/server/src/middleware/auth.ts#L275-L291)と[会社へのアクセス判定](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/server/src/routes/authz.ts#L212-L275)も調査した。Vivantでは画面、実行処理、原本、検索、履歴の各段階で会社と本人の権限を確認する。広報担当者には権限のない社内調査の本文や件数を表示しない。

### 会話から実行への切替

[Speko連携](https://docs.paperclip.ing/connectors/speko/)は社員に声を割り当てる実験機能。公開HTTPS、別アカウント、別料金が必要で、通話は10分まで。[担当一致の検査](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/server/src/services/voice/voice-session-service.ts#L98-L111)があり、[音声の操作](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/server/src/services/voice/speko-protocol.ts#L8-L13)は依頼、質問への回答、結果取得に分かれる。[発話の割込みと業務取消を区別する指示](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/server/src/services/voice/voice-prompts.ts#L3-L11)も参考になる。Vivantでは、発話を途中で止めても進行中の仕事を取り消さない。会話から実行へ移す際は、担当・共有範囲・期限を利用者が確認する。[社内情報を扱う会話の方針](cloud-demo.md)を適用する。

### 品質確認と正式な確定

Paperclipの[承認依頼の再提出](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/server/src/services/approvals.ts#L110-L129)は同じIDで申請内容を差し替えられる。一方、タスクの `requiredQualityReview` が指定された場合は、[文書の最新版IDと添付の識別子・ハッシュ](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/server/src/services/required-quality-review.ts#L44-L72)を確認する。この条件は[完了に変える処理](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/server/src/services/issues.ts#L11958-L11962)からも呼ばれる。ただし[新しい添付を横に追加](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/maps/feature-map/agent-chat.md#L139-L145)しても、旧添付に対する承認は自動で置き換わらない。

Vivantは確定時に原本版、検査結果、現在の提出物版、決裁者、停止状態を一括照合する。例として、原本の金額が訂正された時点で古い週報の確定を禁止し、承認済みでも再検査中と表示する。音声での「了解」は社内確定の操作に含めない。

### 予定、実行、完了の違い

Paperclipの[定例業務の仕様](https://docs.paperclip.ing/reference/api/routines/)では、前の実行が続いている場合と予定時刻を過ぎた場合の扱いを分けている。[実行依頼の受付](https://docs.paperclip.ing/reference/adapters/http/)と[成果物の特定版の取得](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/server/src/routes/issues.ts#L12388-L12398)も別の操作である。Vivantでは「予定」「受付」「実行」「成果物の保存」「検査」「確定」を個別に記録する。予定時刻を過ぎても成果物が届かない場合は、最後に完了した工程と対応する担当者を表示する。

### 費用と停止

Paperclipの[費用・予算ガイド](https://docs.paperclip.ing/guides/day-to-day/costs/)では会社・社員にUTC月次、プロジェクトに累積の上限があり、[予算の事前予約と停止の条件](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/server/src/services/budgets.ts#L245-L298)も確認した。Vivantでは[全社・部門・業務の月間予算と試作専用枠](product-spec.md#budget)を設ける。音声・映像を含めて実行前に費用を確保し、未確定費用をゼロと表示しない。

Paperclipには会社の停止時に[稼働中の社員を止める処理](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/server/src/services/companies.ts#L403-L406)と[再開時に既存の仕事を再評価する処理](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/server/src/services/companies.ts#L348-L357)がある。Vivantでは停止中の新規委任、ツール実行、承認、公開を遮断する。復旧時は案件ごとに再開を許可するまで保留を維持する。

## 3　Vivant独自の受入条件

| 場面 | 確認する結果 |
|---|---|
| AIニュース広報 | 原典の訂正を使った原稿だけを再検査に戻す。旧版を承認できず、原稿の承認だけで自動公開されない |
| 社内の脅威可視化 | 同一案件の通知を集約し、未確認の影響を明示する。担当が決まっても解決と記録しない |
| 部門再編 | 担当者の交代後も元の判断と根拠をたどれる。進行中の仕事や未決の承認が二重に作られない |
| 顧客間の分離と停止 | 他社の原本・会話・業務履歴が見えず、停止後に遅れて届いた結果が確定されない |
| [営業週報の回帰試験](../examples/weekly-sales/README.md) | 進行中420万円、D103の警告2件を1案件に集約。単位不一致は保留し、旧版確定と二重提出は各0件 |

## 4　参考資料の扱い

調査した[本体のライセンス](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/LICENSE#L1-L13)と[公式ドキュメントのライセンス](https://github.com/paperclipai/paperclip-docs/blob/main/LICENSE#L1-L16)は別に公開されている。画面、文章、コードの参照箇所は原典へのリンクで示す。Vivantの製品画面、マニュアル、実装は独自に作成する。
