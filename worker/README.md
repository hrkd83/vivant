# 旧試作・局所試験用の通知集約

[旧試作](../examples/legacy-local/README.md)と単体での検証に使います。VIVANT 本体からは呼び出しません。以下の `server/grouping.ts` と `server/grouping.test.ts` は `examples/legacy-local/server/` に移動しました。

Rust 標準ライブラリだけで動くローカルワーカーです。各通知に設定済みの案件 ID ごとに、通知 ID を初出順にまとめます。同じ案件への再送は 1 件として数え、複数の案件で同じ通知 ID を使った入力は全件を拒否します。実際の監視システムへの接続や脅威判定は行いません。

## ビルドとテスト

Rust と Cargo が使える環境で、プロジェクトのルートから実行します。手元の `.tools` に Rust を配置した場合だけ、先に `export CARGO_HOME="$PWD/.tools/cargo" RUSTUP_HOME="$PWD/.tools/rustup" PATH="$PWD/.tools/cargo/bin:$PATH"` を実行します。

```sh
cargo build --release --offline --manifest-path worker/Cargo.toml
cargo test --offline --manifest-path worker/Cargo.toml
node --test server/grouping.test.ts
```

`server/grouping.ts` が `worker/target/release/vivant-group` を起動します。ビルド前などで実行ファイルが使えない場合は TypeScript が集約し、戻り値の `engine` で区別できます。起動後の失敗や出力の欠落はエラーになります。

標準入力は 1 行につき案件 ID と通知 ID をタブ区切りで渡します。出力は案件ごとに 1 行で、案件 ID の後に通知 ID がタブ区切りで続きます。本文と時刻は渡しません。1 回につき最大 4,096 件、ID は半角英数字と `-`、`_` の 1〜64 文字、待ち時間は 2 秒までです。
