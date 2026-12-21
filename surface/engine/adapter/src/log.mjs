// ログ出力ガード：許可した事象コードと整数カウントだけを出す。取得データは一切出さない。
const CODES = new Set([
  "VH_RUN_START", "VH_LIVE_DISABLED", "VH_ROSTER_SAVED", "VH_SCHEDULE_VERSION",
  "VH_SNAPSHOT_SAVED", "VH_SNAPSHOT_EMPTY", "VH_FETCH_FAILED", "VH_LEDGER_INVALID",
  "VH_RUN_END", "VH_FATAL", "VH_SOURCE_UNSET",
  "VH_STORE_SKIPPED", "VH_STORE_DONE", "VH_STORE_EXISTS", "VH_STORE_FAILED",
  "VH_SAMPLE_SELECTED", "VH_SAMPLE_RECORDED", "VH_SAMPLE_REJECTED",
  "VH_ACCESS_DENIED",
]);
const KEYS = new Set(["segment", "races", "versions", "snapshots", "empty", "failed", "exit", "files", "selected", "recorded", "rejected", "status"]);
let sink = (line) => process.stdout.write(line + "\n");
export function setSink(fn) { sink = fn; }
export function event(code, counts = {}) {
  if (!CODES.has(code)) code = "VH_FATAL";
  const parts = [code];
  for (const [k, v] of Object.entries(counts)) {
    if (!KEYS.has(k) || !Number.isInteger(v)) continue; // 文字列・小数（オッズ等）は捨てる
    parts.push(`${k}=${v}`);
  }
  sink(parts.join(" "));
}
// console と例外表示を封じる。例外メッセージに取得データが混ざっても出さない。
export function installGuard(exit = (c) => process.exit(c)) {
  for (const m of ["log", "info", "warn", "error", "debug", "trace", "dir", "table"]) console[m] = () => {};
  process.removeAllListeners("warning");
  process.on("warning", () => {});
  const fatal = () => { event("VH_FATAL", { exit: 70 }); exit(70); };
  process.on("uncaughtException", fatal);
  process.on("unhandledRejection", fatal);
}

