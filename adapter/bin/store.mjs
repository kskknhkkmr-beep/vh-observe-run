// 非公開の保存先へ、観測台帳と最新ヘッドを追記だけで push する（A案）。鍵はデプロイキー（保存先1つだけに書き込める）。
// 鍵・取得データ・保存先の中身はログに出さない。既にある場所には書かない（上書きなし）。失敗しても再試行しない。
import { mkdtempSync, writeFileSync, rmSync, existsSync, mkdirSync, copyFileSync, statSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { installGuard, event } from "../src/log.mjs";
installGuard();
const here = dirname(fileURLToPath(import.meta.url));
const prefix = JSON.parse(readFileSync(join(here, "..", "config.json"), "utf8")).store.path_prefix;
const repo = process.env.VH_STORE_REPO || ""; const key = process.env.VH_STORE_KEY || "";
const outDir = process.env.VH_OUT_DIR || ""; const seg = process.env.VH_SEGMENT || "";
const runId = `${process.env.GITHUB_RUN_ID || "local"}-${process.env.GITHUB_RUN_ATTEMPT || "0"}`;
const ledger = join(outDir, "ledger.jsonl");
if (!repo || !key) { event("VH_STORE_SKIPPED", { exit: 0 }); process.exit(0); }
if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || !/^[12]$/.test(seg) || !outDir) { event("VH_FATAL", { exit: 2 }); process.exit(2); }
if (!existsSync(ledger) || statSync(ledger).size === 0) { event("VH_STORE_SKIPPED", { exit: 0 }); process.exit(0); }
// GitHub の SSH ホスト鍵（公開値）。これ以外の相手には接続しない。
const KNOWN = "github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl\n";
const tmp = mkdtempSync(join(tmpdir(), "vh-store-"));
let code = 0;
try {
  const kf = join(tmp, "k"); const kh = join(tmp, "kh"); const dest = join(tmp, "repo");
  writeFileSync(kf, key.endsWith("\n") ? key : key + "\n", { mode: 0o600 }); writeFileSync(kh, KNOWN, { mode: 0o600 });
  const env = { PATH: process.env.PATH, HOME: tmp, GIT_TERMINAL_PROMPT: "0",
    GIT_SSH_COMMAND: `ssh -i ${kf} -o IdentitiesOnly=yes -o UserKnownHostsFile=${kh} -o StrictHostKeyChecking=yes -o BatchMode=yes` };
  const git = (...a) => execFileSync("git", a, { stdio: "ignore", env });
  const date = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const rel = join(prefix, date, `seg${seg}`, runId);
  try { git("clone", "-q", "--depth", "1", `git@github.com:${repo}.git`, dest); } catch { event("VH_STORE_FAILED", { exit: 7 }); code = 7; throw 0; }
  if (existsSync(join(dest, rel))) { event("VH_STORE_EXISTS", { exit: 3 }); code = 3; throw 0; }
  mkdirSync(join(dest, rel), { recursive: true });
  let files = 0;
  for (const f of ["ledger.jsonl", "head.json"]) if (existsSync(join(outDir, f))) { copyFileSync(join(outDir, f), join(dest, rel, f)); files++; }
  try {
    git("-C", dest, "add", "--", rel);
    git("-C", dest, "-c", "user.name=vh-store", "-c", "user.email=vh-store@users.noreply.github.com", "commit", "-q", "-m", `observe ${date} seg${seg} ${runId}`);
    git("-C", dest, "push", "-q", "origin", "HEAD");
  } catch { event("VH_STORE_FAILED", { exit: 7 }); code = 7; throw 0; }
  event("VH_STORE_DONE", { files, exit: 0 });
} catch { if (!code) { event("VH_FATAL", { exit: 70 }); code = 70; } }
finally { rmSync(tmp, { recursive: true, force: true }); }
process.exit(code);
