# 封印票への追加（取得アダプター v0.4.1）

- 作成：クロ／2026-12-16 JST（オーナー決定 2026-12-16：①netkeiba 規約の残余リスクを受け入れる、②失敗・拒否の回も台帳を保存する＝A）
- 位置づけ：v0.4.0 に、失敗回の保存と試運転1回の仕組みを加えた版。判定仕様 v0.2.2・432R・.sealed-data は変更しない。

## 封印対象
| 項目 | 値 |
| --- | --- |
| アダプター | vh-observe 0.4.1（spec_ref v0.2.2） |
| 合成指紋（FINGERPRINT.md の定義） | `38c1a1a10022c3238e288084b721da2f9105a6bff5179f46fd9fada6bd30b4b2`（15ファイル） |
| adapter/config.json の SHA-256 | `f34a5bc7adcef50de5dc2da17380c79cf6bd43b0e1f50327af5d60f5126ff863` |
| .github/workflows/vh-observe.yml の SHA-256 | `affde36e856cc9002e8e20575c36cf5178c578a1fdd2127a2626d12695a091fe` |

## v0.4.0 からの変更
- 失敗・拒否の回も保存（オーナー決定②A）：observe ステップを continue-on-error にし、store ステップと head ジョブを !cancelled() で走らせる。観測が失敗した回は、最後の verdict ジョブ（権限なし、exit 1 のみ）で実行全体を失敗として示す。
- 試運転：workflow_dispatch（入力は segment と trial の2つだけ）。trial=true の手動実行に限り、その1回だけ live_fetch_enabled を有効にし、窓がまだ始まっていない最初の1レースだけを観測する。run_id は trial- で始まる。定時実行では config の live_fetch_enabled=false がそのまま効く。
- User-Agent：vh-observe/0.4.1 (+https://github.com/kskknhkkmr-beep/vh-observe-run)
- 変更なし：live_fetch_enabled=false、取得先、拒否時の即停止、間隔・タイムアウト・再試行なし、保存先・vh-head の仕組み、ゲート変数 VH_OBSERVE_ENABLED。

## 試運転の前提
- 手動実行もゲート変数 VH_OBSERVE_ENABLED=true が必要。登録すると定時実行も動くが、live_fetch_enabled=false のため通信せずに終わる。
- 実行日は JRA 開催日（土日）で、指定セグメントにまだ窓の始まっていないレースがある時間帯に押す。開催のない日は出走表が0件で終わる。

## 未確認（試運転で確かめる）
- continue-on-error の失敗時にも、observe の出力（head_seq など）が head ジョブへ渡ること。
- 本物のページ構造との一致、正直な User-Agent の受け付け、拒否時の即停止、ログへのデータ非混入（うみ条件2）。
- 試運転で開催日の探索が繰り返されないこと（うみ指摘3）。
