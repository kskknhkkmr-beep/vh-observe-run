# 封印票への追加（取得アダプター v0.4.3）

- 作成：クロ／2026-12-19 JST（オーナー決定 2026-12-19 11:12：取得は家の回線（Surface）から、ブラウザの名札で行う）
- 位置づけ：開催回の探索の不具合を直し、名乗りを Chrome の形式に切り替えた版。判定仕様 v0.2.2・432R・.sealed-data は変更しない。評価条件も緩めない。
- 旧版の封印：SEAL-ADDENDUM-0.4.1.md・0.4.2.md は変更しない。

## 封印対象
| 項目 | 値 |
| --- | --- |
| アダプター | vh-observe 0.4.3（spec_ref v0.2.2） |
| 合成指紋（FINGERPRINT.md の定義） | `bf8a03ec5f1d6492036eb089faaaa6b4ded3a9d0ffb710998f652b7a21dbbf62`（15ファイル） |
| adapter/config.json の SHA-256 | `d6544ad04395384c05a2c3f5ea45220d9b9532587d893596e23a35dd45391557` |
| .github/workflows/vh-observe.yml の SHA-256 | `affde36e856cc9002e8e20575c36cf5178c578a1fdd2127a2626d12695a091fe`（変更なし） |

## 経緯（2026-12-19）
- 旧 value-horse（race-data.yml）も vh-observe も、開催回を 1〜4 回までしか探していなかった。そのため 5回開催の場（10/24 以降の東京・京都、12月の中山・阪神）が取れず、4回以下の場（新潟・福島・中京）だけが取れていた。
- 12/19 の拒否（403、CloudFront）は名札ではなく、クラウドからの接続が原因だった（クロのクラウドブラウザ＝本物の Chrome でも 403。オーナーの家の回線では表示 OK）。
- オーナーが Surface（家の回線）から Chrome の名札で1回だけ取得：status=200、35,796 バイト、中山の一覧あり（16:32 JST）。
- 「ブラウザの名札にしない」「自分の PC で動かさない」は AI 側が説明なしに置いたもので、オーナーの決定ではなかった。オーナーがリスクを聞いたうえで、ブラウザの名札と家の回線を選んだ。

## v0.4.2 からの変更
- sources.mjs：開催回の探索を 1〜6 回にする（1会場あたりの探りは最大30回。見つかった時点でやめる）。
- transport.mjs：名乗りは、観測用の形式か、決めた形の Chrome（Windows／Android）だけを通す。スマホ版のページ（race.sp.netkeiba.com）は user_agent_sp を使う。Accept-Language を付ける。
- config.json：adapter_version 0.4.3、user_agent を Chrome（Windows）、user_agent_sp を Chrome（Android）にする。
- 変更なし：live_fetch_enabled=false、取得先、間隔1秒以上、タイムアウト、再試行なし、拒否（401/403/429）で即停止、vh-observe.yml、保存先、vh-head。

## 試験（すべて通信なし）
- 全83件合格（新規 test/v043.test.mjs の6件を含む）。
- M1・M2：1〜6回を探し、5回開催の場（合成の中山5回）で12レースを組み立てる。
- M3：ページごとに名札を使い分ける。M4：決めた形以外の名乗りでは通信しない。
- M5：名札を変えても、拒否で即停止・再試行なし。M6：同梱の設定では通信しない。

## 未対応（次の版）
- vh-observe.yml は GitHub のクラウドで動くため、このままでは取得先に断られる。Surface（家の回線）で動かす仕組みは別に設計する（公開リポジトリを Surface に直接つながない形）。
