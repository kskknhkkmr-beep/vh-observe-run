# 封印票への追加（取得アダプター v0.4.2）

- 作成：クロ／2026-12-19 JST（オーナー承認：うみ経由 2026-12-19 09:44。12/19 試運転の失敗を受けた修正）
- 位置づけ：v0.4.1 の試運転で見つかった不具合1件を直し、拒否の番号を残すようにした版。判定仕様 v0.2.2・432R・.sealed-data は変更しない。評価条件も緩めない。
- 旧版の封印：SEAL-ADDENDUM-0.4.1.md は変更しない。v0.4.1 の合成指紋 `38c1a1a1…b4b2` は、コミット 92ac2fb で今も再現できる。

## 封印対象
| 項目 | 値 |
| --- | --- |
| アダプター | vh-observe 0.4.2（spec_ref v0.2.2） |
| 合成指紋（FINGERPRINT.md の定義） | `b4253aae1ae349e6ed602b81fef2985ff883c10e68ce49adbd82dda198671472`（15ファイル） |
| adapter/config.json の SHA-256 | `f34a5bc7adcef50de5dc2da17380c79cf6bd43b0e1f50327af5d60f5126ff863`（v0.4.1 と同じ。変更なし） |
| .github/workflows/vh-observe.yml の SHA-256 | `affde36e856cc9002e8e20575c36cf5178c578a1fdd2127a2626d12695a091fe`（v0.4.1 と同じ。変更なし） |

## 12/19 試運転（run 50418941355）で分かったこと
- observe exit 5：取得先（netkeiba）から 401／403／429 のどれかを受け、設計どおり即停止した。再試行・迂回はしていない。番号は v0.4.1 では記録されないため不明。
- head exit 2：v0.4.1 の不具合。observe が付ける試運転の run_id「trial-<ID>-<回数>」を、headfmt.mjs が `^\d{1,20}-\d{1,3}$` で弾いていた。試運転では必ず失敗する。
- verdict exit 1：observe の失敗を示す、設計どおりの動き。store は成功。
- この試運転は 500R に算入しない。

## v0.4.1 からの変更（adapter/src の4ファイルだけ）
- headfmt.mjs：run_id の形式を `^(trial-)?\d{1,20}-\d{1,3}$` にする。試運転名だけを追加で通し、それ以外の形はこれまでどおり弾く。
- transport.mjs：拒否（401／403／429）を受けたとき、その番号を status として持たせる。拒否後の呼び出しも同じ番号で止まり、通信はしない。応答本文は読まない。
- run.mjs：台帳の access_denied に http_status（401／403／429。それ以外・不明は null）を残す。ログは `VH_ACCESS_DENIED status=<番号> exit=5`（番号が無いときは従来どおり `exit=5` だけ）。
- log.mjs：ログに出してよい整数の項目へ status を足す（整数以外は従来どおり捨てる）。
- 変更なし：config.json（live_fetch_enabled=false、取得先、User-Agent、間隔・タイムアウト）、vh-observe.yml、拒否時の即停止、再試行なし、保存先、vh-head の仕組み、ゲート変数 VH_OBSERVE_ENABLED。

## 試験（すべて通信なし。偽の fetch と合成データだけ）
- 全77件合格（v0.4.1 からの66件＋新規 test/v042.test.mjs の11件）。
- V1・V2：試運転名を通し、似た不正な形（大文字、二重、改行入り、桁あふれ、local など）は弾く。通常の run_id もそのまま通る。
- V3：head.mjs が試運転名で1行だけ追記して exit 0。
- V4：401／403／429 それぞれで番号を持って止まり、以後の通信は0回。
- V5：401／403／429 それぞれで台帳に http_status、ログは番号と終了コードだけ。
- V6：番号が不明・想定外（500、文字列、小数）なら null、ログは従来どおり。
- V7：定時実行の設定（live_fetch_enabled=false）では通信0回のまま。

## 未確認・判断待ち
- User-Agent は config.json を変えないため `vh-observe/0.4.1` のまま。0.4.2 に上げるには config.json の変更が要る（判断待ち）。
- netkeiba に拒否された可能性が高い。次の実取得（試運転を含む）をするかどうかは、オーナーとジンの判断。12/20 の全日試運転は NO-GO。
