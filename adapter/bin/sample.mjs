// 標本照合の証跡。select：観測台帳から照合するレースを決まった規則で選び、選定一覧（連鎖ハッシュ付き）に追記する。
// record：人が JRA 公式ページで読んだ値（JSON 配列）を検証し、選定済みのレースだけ照合台帳に追記する。ログは件数だけ。
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { installGuard, event } from "../src/log.mjs";
import { Ledger, verify } from "../src/ledger.mjs";
import { selectSamples, validateEvidence } from "../src/sample.mjs";
installGuard();
const here = dirname(fileURLToPath(import.meta.url));
const rule = JSON.parse(readFileSync(join(here, "..", "config.json"), "utf8")).sample_rule;
const mode = process.argv[2];
const out = process.env.VH_SAMPLE_LEDGER || "";
const clock = { now: () => Date.now() };
const runId = `${process.env.GITHUB_RUN_ID || "local"}-${process.env.GITHUB_RUN_ATTEMPT || "0"}`;
const lines = (p) => (existsSync(p) ? readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
if (!out || !["select", "record"].includes(mode)) { event("VH_FATAL", { exit: 2 }); process.exit(2); }
let led;
try { led = new Ledger(out, runId, clock); } catch { event("VH_LEDGER_INVALID", { exit: 3 }); process.exit(3); }
const selected = () => lines(out).filter((r) => r.type === "sample_selection").flatMap((r) => r.body.race_ids);
if (mode === "select") {
  const src = process.env.VH_OBS_LEDGER || "";
  if (!src || !verify(src).ok) { event("VH_LEDGER_INVALID", { exit: 3 }); process.exit(3); }
  const ids = selectSamples(lines(src), rule).filter((id) => !selected().includes(id));
  led.append("sample_selection", { rule, race_ids: ids });
  event("VH_SAMPLE_SELECTED", { selected: ids.length, exit: 0 });
  process.exit(0);
}
let items;
try { items = JSON.parse(readFileSync(process.env.VH_EVIDENCE_FILE || "", "utf8")); if (!Array.isArray(items)) throw 0; } catch { event("VH_FATAL", { exit: 2 }); process.exit(2); }
const sel = selected(); const ok = []; let rejected = 0;
for (const e of items) { const v = validateEvidence(e, rule, sel); if (v) ok.push(v); else rejected++; }
if (rejected) { event("VH_SAMPLE_REJECTED", { rejected, exit: 3 }); process.exit(3); } // 1件でも不正なら何も書かない
for (const v of ok) led.append("sample_check", v);
event("VH_SAMPLE_RECORDED", { recorded: ok.length, exit: 0 });
