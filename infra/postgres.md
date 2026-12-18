# Vivant の台帳用 PostgreSQL

[postgres.bicep](modules/services/postgres.bicep) は、環境ごとに専用の Azure Database for PostgreSQL Flexible Server 17 とデータベース `vivant` を新設する設計です。既存のモデル提供用 Foundry とはリソースグループも認証も分けます。ローカルの PGlite はそのまま利用できます。

| 設定                         | dev / stg / prod     |
| ---------------------------- | -------------- |
| コンピューティング           | Burstable B1ms |
| ストレージ                   | 32 GiB 固定    |
| 高可用性                     | オフ           |
| 自動バックアップの保持       | 7日            |
| 別リージョンへのバックアップ | オフ           |

[初期容量](config/capacity/postgresql.json)は3つのプロファイルで共通です。[会話と業務のテーブル設計](../docs/chat-storage.md)を参照してください。[Burstable](https://learn.microsoft.com/en-us/azure/postgresql/compute-storage/concepts-compute) は継続的な高負荷で CPU クレジットを使い切るため、空き容量とあわせて監視します。稼働数の上限は負荷試験で判断します。[指定時点への復元](https://learn.microsoft.com/en-us/azure/postgresql/backup-restore/concepts-backup-restore)は別サーバーに行い、権限、接続先、台帳の整合性を検証してから切り替えます。リージョン障害対策は別途設計が必要です。

## 接続経路と管理境界

- [VNet 統合](https://learn.microsoft.com/en-us/azure/postgresql/network/concepts-networking-private)を使い、専用サブネットを `Microsoft.DBforPostgreSQL/flexibleServers` に委任します。公開アクセスは無効です。環境別の Private DNS ゾーンを同じ VNet にリンクし、アプリと管理端末は出力 `fqdn` のホスト名で接続します。
- [サーバー](https://learn.microsoft.com/en-us/azure/templates/microsoft.dbforpostgresql/2025-08-01/flexibleservers)の認証は Microsoft Entra 専用です。サーバーのシステム割り当て ID、[運用管理者の Entra グループ](https://learn.microsoft.com/en-us/azure/templates/microsoft.dbforpostgresql/2025-08-01/flexibleservers/administrators)、アプリ専用のユーザー割り当てマネージド ID（UAMI）を分けます。環境ごとにグループと UAMI を分離し、社員別の Hosted Agent には台帳への直接のログイン権限を与えません。
- 新設時にリソース名の空きと、管理グループの表示名・オブジェクト ID を照合します。既存リソースの設定変更には使いません。管理グループを変更する場合は、旧管理者が残っていないかも確認します。

## 新設後の初期設定

Bicep は SQL を自動実行しません。次の操作は新設した専用サーバーを対象に、運用管理者が一度行う手順です。[postgres.sql](postgres.sql) は `vivant` DB の `PUBLIC` 権限を制限するため、他用途と共用する DB には適用しません。

1. VNet に到達できる管理端末で、管理グループのメンバーとして [PostgreSQL 用の Entra トークン](https://learn.microsoft.com/en-us/azure/postgresql/security/security-entra-configure)を取得します。`PGHOST` に出力 `fqdn`、`PGUSER` にグループの表示名、`PGSSLMODE=verify-full` と `PGSSLROOTCERT` に[信頼済みルート証明書](https://learn.microsoft.com/en-us/azure/postgresql/security/security-tls)のパスを設定します。トークンは接続時にパスワードとして安全に渡し、コマンド引数・ファイル・ログに残しません。
2. `APP_PRINCIPAL_ID` に**アプリ UAMI の principalId**（サービスプリンシパルのオブジェクト ID）を指定します。トークン取得時に使う clientId と区別してください。プロジェクトルートで以下を実行します。

   ```sh
   psql -X -d postgres -v app_object_id="$APP_PRINCIPAL_ID" -f infra/postgres.sql
   ```

3. 最初のトランザクションは `postgres` DB で[オブジェクト ID と非管理者ロール](https://learn.microsoft.com/en-us/azure/postgresql/security/security-manage-entra-users)を対応付けます。既存の `vivant_app` が異なる ID の場合は中止します。次に同じ管理者で `vivant` に再接続し、DB の `CONNECT` と `vivant` スキーマの `USAGE, CREATE` を付与します。後半だけ失敗した場合は、権限や経路を確認後に同じ ID で再実行できます。ほかの DB の既定権限には変更を加えません。
4. アプリは [UAMI のトークン](https://learn.microsoft.com/en-us/azure/postgresql/security/security-connect-with-managed-identity)を新規接続時に取得・更新し、ユーザー `vivant_app` で `vivant` に接続します。スコープは `https://ossrdbms-aad.database.windows.net/.default` です。接続文字列に固定トークンを保存しません。アプリの新しい接続で次の結果が順に `vivant`、`vivant_app`、`vivant`、`false` であることを確認します。

   ```sql
   SELECT current_database(), current_user, current_schema(),
          has_schema_privilege('public', 'CREATE');
   ```

[台帳の初期化処理](../server/ledger.ts)はスキーマ名を省略してテーブルと索引を作成し、起動時に移行も行います。そのため DB 別の [search_path](https://www.postgresql.org/docs/17/ddl-schemas.html) の既定値を `vivant` に設定し、当該スキーマだけで DDL を許可します。将来移行処理を分離した時点で、作成権限とオブジェクト所有権を移行専用ロールへ移します。
