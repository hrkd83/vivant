# VIVANT の Azure 試作費用

2026年12月23日更新　｜　[対象の構成](README.md) · [Bicep](main.bicep) · [ローカルで試す](local/README.md)

**東日本で本体が月40時間稼働する場合、基盤と本体の月額は約27,104円。** 旧試算の月10,417円に、決裁要約、承認済みの業務手順、品質確認済みの成果物の抜粋を検索する Foundry IQ 専用基盤を加えた。同期ジョブの平均稼働時間を1回30秒と仮定すると月約27,313円。さらに下記のハヤトの計算時間・通話・Luna の利用例を加えると月約28,954円となる。検索量や通信量に応じた料金は別途かかる。

金額は[Azure Retail Prices API](https://learn.microsoft.com/ja-jp/rest/api/cost-management/retail-prices/azure-retail-prices)の従量課金の公開単価に基づく概算。旧構成の単価は2026年12月17日の試算を引き継ぎ、追加分は2026年12月23日に確認した。1か月730時間。専用の試作環境1組を対象とし、共有サブスクリプションの無料枠、契約割引、税、為替変動は反映していない。実際に課金された金額ではない。

## Foundry IQ の標準化で増える固定費

[専用の検索基盤](modules/services/knowledge.bicep)は `foundation` で作成する。東日本で[既定の容量](config/capacity/search.json)を730時間保有すると、**月約16,687円**が追加でかかる。うち約93％が Azure AI Search の料金。

| 追加するもの | 公開単価と計算条件 | 月の増加額 |
|---|---|---:|
| [Azure AI Search Basic](https://prices.azure.com/api/retail/prices?currencyCode=%27JPY%27&%24filter=armRegionName%20eq%20%27japaneast%27%20and%20productName%20eq%20%27Azure%20AI%20Search%27%20and%20meterName%20eq%20%27Basic%20Unit%27) | 1パーティション × 1レプリカで1検索ユニット。21.1596円/時 × 730時間 | 15,447円 |
| [Private Endpoint](https://prices.azure.com/api/retail/prices?currencyCode=%27JPY%27&%24filter=armRegionName%20eq%20%27Global%27%20and%20meterName%20eq%20%27Standard%20Private%20Endpoint%27) | Search 用に1個追加し、Foundry 用と合わせて2個。1.5909円/時 × 730時間 | 1,161円 |
| [Private DNS](https://prices.azure.com/api/retail/prices?currencyCode=%27JPY%27&%24filter=serviceName%20eq%20%27Azure%20DNS%27%20and%20meterName%20eq%20%27Private%20Zone%27%20and%20armRegionName%20eq%20%27Zone%202%27) | Search 用に1ゾーン追加し、合計5ゾーン。最初の25ゾーンの単価で計算 | 80円 |
| **固定費の増加額** | **丸め前の金額を合算** | **16,687円** |

旧構成の基盤だけで月10,073円。検索基盤を加えると月26,760円で、アプリの稼働40時間分の約344円を加えて月27,104円となる。[専用の検索サービスは確保した容量に応じて時間課金される](https://learn.microsoft.com/ja-jp/azure/search/search-sku-manage-costs)。本体を0台に縮退しても、`knowledgeRetrieval` を `{"mode":"off"}` にして自動検索と同期を停止しても、上の固定費は残る。

### 同期ジョブと検索回数で変わる料金

[索引を更新する Container Apps Job](modules/container-apps/app.bicep) は `application` と `access` で動く。自動同期が有効な場合は15分ごとに起動し、月730時間で約2,920回。業務の予定を確認する `scheduledJobMinutes` を0にしても動く。[配備直後の同期](../scripts/deployment/start-knowledge-sync.ps1)も実行ごとに加算する。

[ジョブの課金対象](https://learn.microsoft.com/ja-jp/azure/container-apps/billing)は実際にレプリカが動いた時間。[東日本の稼働単価](https://prices.azure.com/api/retail/prices?currencyCode=%27USD%27&%24filter=armRegionName%20eq%20%27japaneast%27%20and%20serviceName%20eq%20%27Azure%20Container%20Apps%27%20and%20skuName%20eq%20%27Standard%27)と下記の換算比率を使うと、0.5 vCPU・1 GiB で1時間約8.59円。月額の目安は **2,920回 × 1回の平均稼働秒数 ÷ 3,600 × 8.59円**。平均10秒なら約70円、30秒なら約209円、60秒なら約418円。いずれも仮定で、起動時間を含む実測値に置き換える。

[内部の検索処理](../server/knowledgeRetrieval.ts)は `minimal` で関連箇所を抽出する。[検索と順位付けの料金](https://learn.microsoft.com/en-us/azure/search/agentic-retrieval-overview#billing)は処理したトークン量で決まり、[東日本の公開単価](https://prices.azure.com/api/retail/prices?currencyCode=%27JPY%27&%24filter=armRegionName%20eq%20%27japaneast%27%20and%20productName%20eq%20%27Azure%20AI%20Search%27%20and%20meterName%20eq%20%27Agentic%20Retrieval%20Minimum%20Reasoning%20Tokens%27)は課金対象1,000トークンあたり0.0035円。検索1回あたりの処理量は資料次第で変わる。この費用、Private Link のデータ処理料、DNS 照会料、任意の社外検索先や Copilot Studio の利用料は上記の月額に含めていない。

現在の配備テンプレートは管理 API `2025-05-01` と `semanticSearch: 'standard'` を使うため、検索の無料枠を超えた分は従量課金となる。[管理 API のバージョンによって課金設定が変わる](https://learn.microsoft.com/en-us/azure/search/agentic-retrieval-how-to-enable-disable)ため、更新時は設定を再確認する。

## 参考　Foundry IQ 追加前の本体サイズの比較

以下の比較表は検索基盤を含まない旧試算。従来は最小1台、1 vCPU・2 GiBで40時間をアクティブ料金、690時間を待機料金とした。旧試算の縮小後は最小0台、0.5 vCPU・1 GiBで縮退待ちを含む40時間を稼働時間と仮定した。

| リソース | 本体1台を維持 | 最小0台に縮小 |
|---|---:|---:|
| Container Apps 稼働40時間 | 687円 | 344円 |
| Container Apps 残り690時間 | 3,557円 | 0円 |
| PostgreSQL Flexible Server | 3,722円 | 3,722円 |
| Container Registry | 806円 | 806円 |
| Load Balancer | 2,904円 | 2,904円 |
| Public IP 2個 | 1,161円 | 1,161円 |
| Private Endpoint | 1,161円 | 1,161円 |
| Private DNS 4ゾーン | 318円 | 318円 |
| **合計** | **14,317円** | **10,417円** |

小計・合計は丸め前の単価から計算するため、表示額の合算と1円の差がある。従来の[待機料金](https://learn.microsoft.com/azure/container-apps/billing)はCPU・メモリとも1単位秒あたり0.000003ドルで計算した。どちらもモデル、Hosted Agentのセッション、変動する処理・転送量の料金を含まない。

経営ボードの5名を別々に登録する場合も、セッションの計算料は各人の課金時間を合算する。全員が同時に1時間稼働すると、0.25 vCPU・0.5 GiBで合計約27円となる。本部の12名全員がそれぞれ同条件で1時間稼働する場合はこの2.4倍。推論・音声は別途。

## 現行構成で保有期間を変えた場合

| 基盤を保有する期間 | 本体が全時間0台 | 本体が全時間1台 | 同期を平均30秒と仮定した追加額 |
|---|---:|---:|---:|
| 24時間 | 880円 | 1,086円 | 7円 |
| 3日間 | 2,639円 | 3,258円 | 21円 |
| 7日間 | 6,159円 | 7,602円 | 48円 |
| 1か月 | 26,760円 | 33,032円 | 209円 |

本体の各列は検索基盤込み。同期の列は自動同期が全期間有効な場合に加える。短期の額はその期間だけ環境全体を保有し、月単価を時間按分した目安。料金の計上単位で差が出る。

**3日間の試用例**　3日間のうち本体が10時間稼働し、同期を平均30秒で288回、音声を10分ずつ3回、ハヤトの計算環境を合計1時間、Luna を入力100万・出力20万トークン使うと約3,020円。期間の終わりに必要なデータを保全し、専用リソースの撤去まで行う前提。自動撤去の設定はない。既存のモデル用 Foundry や APIM は撤去の対象に含めない。

## 参考　検索基盤を加える前の月10,417円の内訳

| 項目 | 試算の条件 | 1か月 |
|---|---|---:|
| [PostgreSQL Flexible Server](https://azure.microsoft.com/ja-jp/pricing/details/postgresql/flexible-server/) | B1ms 4.1365円/時、32 GiB × 21.9551円/月、HAなし | 3,722円 |
| [Container Registry](https://azure.microsoft.com/ja-jp/pricing/details/container-registry/) | Basic 26.5052円/日 | 806円 |
| [Load Balancer](https://azure.microsoft.com/ja-jp/pricing/details/load-balancer/) | Standard 基本ルール枠 3.9774円/時 | 2,904円 |
| [パブリックIP](https://azure.microsoft.com/ja-jp/pricing/details/ip-addresses/) | Standard IPv4 2個 × 0.7955円/時 | 1,161円 |
| [Private Endpoint](https://azure.microsoft.com/ja-jp/pricing/details/private-link/) | Foundry向け1個 × 1.5909円/時 | 1,161円 |
| [Private DNS](https://azure.microsoft.com/ja-jp/pricing/details/dns/) | 4ゾーン × 79.5475円/月 | 318円 |
| **基盤の小計** | **アプリを起動する前から発生** | **10,073円** |
| [Container Apps](https://azure.microsoft.com/ja-jp/pricing/details/container-apps/) | Consumption、0.5 vCPU、1 GiB、稼働40時間と0台690時間 | 344円 |
| **旧構成の月額** | **検索基盤、同期ジョブ、外部モデル・Hosted Agent を加える前** | **10,417円** |

- アプリの公開設定とContainer Apps環境の種別は別に決まる。[今回の環境](modules/container-apps/runtime.bicep)は外部向けのworkload profiles環境にVNetを接続している。[自動作成される標準ロードバランサーと送受信用IP](https://learn.microsoft.com/ja-jp/azure/container-apps/custom-virtual-networks#managed-resources)を予算に含めた。旧構成では Foundry 用に1個、現行構成では Search 用を加えて2個の Private Endpoint を使う。Container Apps 環境自体の Private Endpoint は作成しない。
- [Container Appsの課金条件](https://learn.microsoft.com/ja-jp/azure/container-apps/billing)では最小0台のとき、レプリカが起動している時間をアクティブ料金で見込む。縮退を待つ時間、処理中の通信も含む。40時間はレプリカの合計稼働時間で、利用者の操作時間とは異なる。0台の間はCPU・メモリの課金がない。
- 1秒あたりの単価は丸め誤差を避けるため米ドル建てで計算し、公開単価の円換算比率相当の1ドル159.095円を使用。CPUは1 vCPU秒あたり0.000024ドル、メモリは1 GiB秒あたり0.000003ドル。現在のサイズなら **1時間あたり約8.59円**。CPUとメモリの月間無料枠が全量残っていればこのサイズで100時間分相当。月200万件を超えるHTTPリクエスト等は別途。
- 転送量、ロードバランサー・Private Linkの処理量、DNS照会、超過バックアップ、ACRの追加ストレージ、既存の社内ゲートウェイや外部ツールは利用量に応じて加算。モデル以外に別の有料機能を有効にした場合も再試算する。

## ハヤトの利用料を加算する場合

モデルは既存の外部サービスで利用するため、VIVANT専用リソースグループの費用集計と分けて確認する。[このBicep](modules/services/foundry.bicep)にはHosted Agentのバージョン登録やモデル配備は含まれていない。以下は接続後に発生する利用例。

| 対象 | ひと月の利用例 | 追加額 |
|---|---|---:|
| [GPT-Live-1](https://learn.microsoft.com/en-us/azure/foundry/openai/concepts/gpt-live#cost-model) | Global Standard 477.285円/時。1日10分 × 20日 | 1,591円 |
| [GPT-6 Luna](https://prices.azure.com/api/retail/prices?currencyCode=%27JPY%27&%24filter=armRegionName%20eq%20%27japaneast%27%20and%20contains%28meterName%2C%276-luna%20ShortCo%27%29) | Global Standard 短コンテキストの通常入力100万トークン × 15.9095円/100万、出力20万 × 79.5475円/100万 | 32円 |
| [Foundry Hosted Agent](https://learn.microsoft.com/en-us/azure/foundry/agents/concepts/hosted-agents#pricing) | 0.25 vCPU、0.5 GiB。17.3954円/vCPU時と2.0651円/GiB時。全処理の課金時間の合計を200分と仮定 | 18円 |
| **追加額の合計** | 高推論モデル、Decision、ツール利用を除く | **1,641円** |

[音声の公開単価](https://prices.azure.com/api/retail/prices?currencyCode=%27JPY%27&%24filter=armRegionName%20eq%20%27japaneast%27%20and%20meterName%20eq%20%27Live%201%20Gl%20Unit%27)は約7.95円/分。無音や裏側の処理待ちも通話時間に含まれ、WebRTCでは1接続につき最低15秒。要約、専門相談、要件整理のトークン数は会話の長さや参照する資料で変わる。上のトークン数は予算用の仮定。

[Hosted Agentの計算料](https://prices.azure.com/api/retail/prices?currencyCode=%27JPY%27&%24filter=armRegionName%20eq%20%27japaneast%27%20and%20productName%20eq%20%27Foundry%20Agents%27%20and%20contains%28meterName%2C%27Usage%27%29)はセッションごとの割り当て量と課金時間で決まる。登録しただけでセッションがなければ計算料は発生しない。上のサイズでは合算した課金時間1時間につき約5.38円。終了後に停止を確認するまでの待ち時間も見込む。休止済みの時間は計算料の対象外。

## セッション停止で削減できる待機分

例えば独立した1,000回の処理が終了した後、すべて既定の15分間を待つと、待機だけで合計250時間、約1,345円。2分間なら合計約33時間、約179円になる。これは待機時間だけの比較で、処理の実行や起動の費用は別にかかる。

VIVANTは終了・中断のたびに[セッション停止API](https://learn.microsoft.com/en-us/azure/foundry/agents/how-to/manage-hosted-sessions#stop-a-session)を直ちに呼ぶ。2分の無操作タイムアウトは停止が届かない場合の備え。実際の停止までの時間や、次の処理での起動待ちは配備後に測定する。音声と計算セッションの時間は別々に集計する。通話だけを続けている間もLive利用料は発生する。
