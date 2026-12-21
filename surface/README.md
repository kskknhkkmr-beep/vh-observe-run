# Surface 観測ランナー（試運転用、2026-12-21 クロ）

12/26・27 の試運転（500R 非算入）のために、Surface（家の回線）で動かす一式です。判定仕様 v0.2.2・432R・.sealed-data・adapter/ の封印済みファイルには触れていません。

- 入口：`node surface-run.mjs --segment 1|2`（Windows のタスクが枠ごとに1回呼ぶ）
- 順番：開催日の判定 → started → 版の照合（expectedCommit）→ 時刻・枠の判定 → 取得部品の組み立て → 取得・保存 → 両保存先を早送りのみで写す
- 取得：engine/adapter は v0.4.3（ce88d28）とバイト一致（開催回1〜6、ブラウザの名札、間隔1秒以上、401 は即完全停止、403・429 は次の開催日に自動再開、2開催日連続で完全停止）
- connect/：Surface → GitHub の接続試験の入口（surface-integrated-smoke.mjs。`--ssh-start-check-only` は通信なし）
- 保存先：非公開は vh-observe-store の main、公開は vh-observe-run の専用ブランチ（例 vh-trial-head）。コードの main には書かない（設定で main は拒否）。
- 試験：`node --test *.test.mjs`（90件）、`cd connect && node --test *.test.mjs`（13件）。通信なし。

## 置く前に必ず（オーナー判断 12/21 12:15・うみ 12/21 12:29 の条件）
- surface-config.json は、surface-config.example.json をもとにクロが作り、**うみが照合してから** Surface に置く。うみの確認が返る前に置いたり、タスクを ON にしたりしない。
- 設定には "series": "trial" と "counts_for_500R": false が必ず要る（一星さん 2026-12-21 13:26：12/26〜28 の記録は試運転で、500R に数えない）。どちらかが違うと入口は動かない。開催日 raceDays は実在する日付で、空にできない（12/26・27・28、一星さん 13:23）。
- 設定ファイルを置いてタスクを ON にした時点で、観測を始めてよい扱い（オーナー判断 12/21 12:15）。

## 再開の手順（完全停止のあと）
- 完全停止の理由が 401・2開催日連続の拒否なら：オーナーの一言のあと、clearHalt で halted.json を halted-NNN.json に移し、resumed を送る。
- 版違い（version_mismatch）で止まった場合：版を直したあと、制御フォルダの **version-halted.json を消す**（消さないと、次に版がずれたときに知らせが出ない）。
- 記録の食い違いで止まった場合：自動では直さない。人が記録を確かめる。

## 未確認
- Windows・Surface 上での実行、ssh、自動起動、スリープ復帰
- 実 GitHub への保存（connect の接続試験が先）、hub-signal への実書き込み（鍵の登録が先）
- 見張り（hub-signal-watch.yml）は下書き。hub-signal への配置はオーナー承認が要る

