# 封印対象の合成指紋（定義）

1. 対象：リポジトリ相対パスが `adapter/` で始まる全ファイルと、`.github/workflows/vh-observe.yml`。試験（test/）・本書・tools/ は対象外。
2. 各ファイルの内容（バイト列そのまま）の SHA-256 を、小文字16進64桁で求める。
3. 1ファイル1行で `<SHA-256>` + 半角スペース2つ + `<パス>` + LF（0x0A）とする（sha256sum の出力形式と同じ）。
4. 行をパスのバイト順（LC_ALL=C）で昇順に並べ、そのまま連結する（区切りの追加なし、末尾は最後の行のLFで終わる）。
5. 連結したバイト列の SHA-256 を合成指紋とする。

再現手順（どちらでも同じ値になる）：
- シェル：`find adapter .github/workflows/vh-observe.yml -type f | LC_ALL=C sort | xargs sha256sum | sha256sum`
- Node：`node tools/fingerprint.mjs`
