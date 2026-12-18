# Vivant の Azure 試作費用

2026年12月17日試算　｜　[対象の構成](README.md) · [Bicep](main.bicep) · [ローカルで試す](local/README.md)

**基盤と本体で月約10,400円。** 東日本で本体のレプリカが月40時間稼働し、残り690時間は0台と仮定した。従来の試算（1 vCPU・2 GiBで1台を維持し、40時間利用）から約3,900円減る。ハヤトの計算時間と音声をそれぞれ月200分、下記のLuna利用を加えると月約12,100円。

金額は[Azure Retail Prices API](https://learn.microsoft.com/ja-jp/rest/api/cost-management/retail-prices/azure-retail-prices)の従量課金の公開単価に基づく概算。1か月730時間。専用の試作環境1組を対象とし、共有サブスクリプションの無料枠、契約割引、税、為替変動は反映していない。実際に課金された金額ではない。

## 変更前の約14,300円との比較

同じ東日本の単価と月730時間で再計算。従来は最小1台、1 vCPU・2 GiBで40時間をアクティブ料金、690時間を待機料金とした。変更後は最小0台、0.5 vCPU・1 GiBで縮退待ちを含む40時間を稼働時間と仮定した。

| リソース | 変更前 | 変更後 |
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

## 期間による違い

| 基盤を保有する期間 | アプリが全時間0台 | アプリが全時間1台 |
|---|---:|---:|
| 24時間 | 331円 | 537円 |
| 3日間 | 993円 | 1,612円 |
| 7日間 | 2,318円 | 3,761円 |
| 1か月 | 10,073円 | 16,344円 |

各列は基盤込み。短期の額は環境全体をその期間だけ保有し、月単価を時間按分した目安。料金の計上単位で差が出る。アプリの停止や非公開化を行っても、DB・ACR・接続用リソースの料金は残る。モデルやHosted Agentの利用料は下記の別計算となる。

**数千円で最初の確認をする例**　3日間の保有中に本体が合計10時間稼働し、音声を10分ずつ3回、ハヤトの計算環境を合計1時間、Lunaを入力100万・出力20万トークン使うと約1,360円。期間の終わりに必要なデータを保全し、専用リソースの撤去まで行う前提。自動撤去の設定はない。既存のモデル用FoundryやAPIMは撤去の対象に含めない。

## 基盤とアプリの内訳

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
| **月額の合計** | **外部モデル・Hosted Agentの利用料を加える前** | **10,417円** |

- アプリの公開設定とContainer Apps環境の種別は別に決まる。[今回の環境](modules/container-apps/runtime.bicep)は外部向けのworkload profiles環境にVNetを接続している。[自動作成される標準ロードバランサーと送受信用IP](https://learn.microsoft.com/ja-jp/azure/container-apps/custom-virtual-networks#managed-resources)を予算に含めた。Private EndpointはFoundry向けで、Container Apps環境のPrivate Endpointは作成しない。
- [Container Appsの課金条件](https://learn.microsoft.com/ja-jp/azure/container-apps/billing)では最小0台のとき、レプリカが起動している時間をアクティブ料金で見込む。縮退を待つ時間、処理中の通信も含む。40時間はレプリカの合計稼働時間で、利用者の操作時間とは異なる。0台の間はCPU・メモリの課金がない。
- 1秒あたりの単価は丸め誤差を避けるため米ドル建てで計算し、公開単価の円換算比率相当の1ドル159.095円を使用。CPUは1 vCPU秒あたり0.000024ドル、メモリは1 GiB秒あたり0.000003ドル。現在のサイズなら **1時間あたり約8.59円**。CPUとメモリの月間無料枠が全量残っていればこのサイズで100時間分相当。月200万件を超えるHTTPリクエスト等は別途。
- 転送量、ロードバランサー・Private Linkの処理量、DNS照会、超過バックアップ、ACRの追加ストレージ、既存の社内ゲートウェイや外部ツールは利用量に応じて加算。モデル以外に別の有料機能を有効にした場合も再試算する。

## ハヤトの利用料を加算する場合

モデルは既存の外部サービスで利用するため、Vivant専用リソースグループの費用集計と分けて確認する。[このBicep](modules/services/foundry.bicep)にはHosted Agentのバージョン登録やモデル配備は含まれていない。以下は接続後に発生する利用例。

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

Vivantは終了・中断のたびに[セッション停止API](https://learn.microsoft.com/en-us/azure/foundry/agents/how-to/manage-hosted-sessions#stop-a-session)を直ちに呼ぶ。2分の無操作タイムアウトは停止が届かない場合の備え。実際の停止までの時間や、次の処理での起動待ちは配備後に測定する。音声と計算セッションの時間は別々に集計する。通話だけを続けている間もLive利用料は発生する。
