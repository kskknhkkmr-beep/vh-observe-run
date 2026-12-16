# 封印票への追加（取得アダプター v0.3.0）

- 作成：クロ／2026-12-16 JST（オーナー決定 2026-12-16 に基づく準備工程）
- 位置づけ：観測開始前に封印対象へ追加する、採用アダプターとその設定の記録。判定仕様 v0.2.2 は変更しない。

## 追加する封印対象
| 項目 | 値 |
| --- | --- |
| アダプター | vh-observe 0.3.0（spec_ref v0.2.2） |
| 合成指紋（FINGERPRINT.md の定義） | `b09db2007c90a4eb91d784c2cdd54092c1be06aad7b38436ab1345e10c47df11`（15ファイル） |
| adapter/config.json の SHA-256 | `34f6958c6e6d7fa4d1b3f7e1206e0c51ba79fa35969ea816b835486fa9969af7` |
| .github/workflows/vh-observe.yml の SHA-256 | `36918f2f8f09f4d108290d6c5369d1fe1cdaa4328523d854539590ac26981e92` |

## 封印時点の設定（すべて無効のまま）
- `live_fetch_enabled`：false（実取得は許諾確認、またはオーナーの明示的な残余リスク受け入れまで無効。試し取得も含む）
- `source`（取得先 URL）：すべて null。出走表・発走時刻の解析器（adapter/src/sources.mjs）：null（未実装）
- 取得の間隔：最小 1000 ms（設定値が小さくても 1000 ms）、タイムアウト 10 秒、再試行なし
- 標本照合の規則：観測したレースのうち第11レース。項目は winner_horse_number と win_payout_yen。記録者は owner または umi（人が JRA 公式ページを目で読む）
- 保存先：リポジトリ変数 `VH_STORE_REPO` とシークレット `VH_STORE_DEPLOY_KEY`（非公開の保存先1つだけに書けるデプロイキー）。未設定の間は書き込まない
- 保存の形：`observations/<日付>/seg<1|2>/<run_id>/` に追記だけ（既にあれば書かない）
- 観測の起動：リポジトリ変数 `VH_OBSERVE_ENABLED` が 'true' のときだけ

## 実取得を有効にするとき（別途オーナーの GO）
1. netkeiba の利用許諾の確認（第15条への回答を含む）、またはオーナーの明示的な残余リスク受け入れ
2. 実物の応答で、出走表・発走時刻の解析器を実装し、試験と監査を通す
3. `source` と `live_fetch_enabled` を変えた版を作り、指紋を取り直して再封印・再監査する

## 変更しないもの
判定仕様 v0.2.2、432R、.sealed-data、本番、実弾。
