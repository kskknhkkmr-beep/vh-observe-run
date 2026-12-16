import { readFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { installGuard, event } from "../src/log.mjs";
import { liveTransport } from "../src/transport.mjs";
import { runSegment } from "../src/run.mjs";
installGuard();
const here = dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(readFileSync(join(here, "..", "config.json"), "utf8"));
const segmentId = Number(process.env.VH_SEGMENT || "0");
const outDir = process.env.VH_OUT_DIR || "";
if (!config.segments.some((s) => s.id === segmentId) || !outDir) { event("VH_FATAL", { exit: 2 }); process.exit(2); }
mkdirSync(outDir, { recursive: true });
// 公開 vh-head ブランチの最新行（読み取りのみ）。形式が不正なら止める。
let externalHead = null;
const hp = process.env.VH_HEAD_FILE || "";
if (hp && existsSync(hp)) {
  const last = readFileSync(hp, "utf8").split("\n").filter(Boolean).at(-1);
  if (last) {
    try { const h = JSON.parse(last); if (!Number.isInteger(h.seq) || !/^[0-9a-f]{64}$/.test(h.hash)) throw 0; externalHead = { seq: h.seq, hash: h.hash }; }
    catch { event("VH_LEDGER_INVALID", { exit: 3 }); process.exit(3); }
  }
}
const clock = { now: () => Date.now(), sleepUntil: (t) => new Promise((r) => setTimeout(r, Math.max(0, t - Date.now()))) };
const date = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const code = await runSegment({ config, segmentId, date, transport: liveTransport(config), clock, outDir, externalHead, runId: `${process.env.GITHUB_RUN_ID || "local"}-${process.env.GITHUB_RUN_ATTEMPT || "0"}` });
process.exit(code);
