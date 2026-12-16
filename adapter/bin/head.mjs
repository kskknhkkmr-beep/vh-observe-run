// vh-head ブランチへ、seq・hash・run_id の1行だけを追記して push する。履歴の書き換えはしない。
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { installGuard, event } from "../src/log.mjs";
import { validateHead } from "../src/headfmt.mjs";
installGuard();
const h = validateHead(process.env.HEAD_SEQ ?? "", process.env.HEAD_HASH ?? "", process.env.HEAD_RUN ?? "");
const dir = process.env.VH_HEAD_DIR || "";
if (!h || !dir) { event("VH_FATAL", { exit: 2 }); process.exit(2); }
const file = join(dir, "heads.jsonl");
const prev = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).at(-1) : null;
if (prev && JSON.parse(prev).seq > h.seq) { event("VH_LEDGER_INVALID", { exit: 3 }); process.exit(3); } // 巻き戻りは記録しない
appendFileSync(file, JSON.stringify(h) + "\n", { flag: "a" });
const git = (...a) => execFileSync("git", ["-C", dir, ...a], { stdio: "ignore" });
git("-c", "user.name=vh-head", "-c", "user.email=vh-head@users.noreply.github.com", "commit", "-q", "-m", `head ${h.seq}`, "--", "heads.jsonl");
if (process.env.VH_HEAD_PUSH === "1") git("push", "-q", "origin", "HEAD:vh-head");
event("VH_RUN_END", { exit: 0 });
