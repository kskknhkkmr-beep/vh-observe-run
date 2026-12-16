import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync, readFileSync, existsSync, mkdirSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { tmp, CANARY_ODDS } from "./helpers.mjs";
const STORE = new URL("../adapter/bin/store.mjs", import.meta.url).pathname;
const KEY = "-----BEGIN OPENSSH PRIVATE KEY-----\nCANARYKEYMATERIAL\n-----END OPENSSH PRIVATE KEY-----";
// 偽の git：引数と GIT_SSH_COMMAND・鍵ファイルの権限を記録し、clone で空の作業コピーを作る。ネットワークには出ない。
function shim(fail = "", exists = "") {
  const bin = tmp(); const log = join(bin, "log");
  writeFileSync(join(bin, "git"), `#!/bin/sh
echo "ARGS $*" >> ${log}
echo "SSH $GIT_SSH_COMMAND" >> ${log}
k=$(echo "$GIT_SSH_COMMAND" | sed -n 's/.*-i \\([^ ]*\\) .*/\\1/p'); [ -n "$k" ] && [ -f "$k" ] && echo "KEYMODE $(stat -c %a "$k") $k" >> ${log}
case "$1" in clone) [ "${fail}" = clone ] && exit 1; for d; do :; done; mkdir -p "$d/.git"; [ -n "${exists}" ] && mkdir -p "$d/${exists}"; exit 0;; esac
for a; do [ "$a" = push ] && [ "${fail}" = push ] && exit 1; done
exit 0
`); chmodSync(join(bin, "git"), 0o755);
  return { bin, log, read: () => (existsSync(log) ? readFileSync(log, "utf8") : "") };
}
function outDir(withLedger = true) { const d = tmp(); if (withLedger) { writeFileSync(join(d, "ledger.jsonl"), `{"odds":"${CANARY_ODDS}"}\n`); writeFileSync(join(d, "head.json"), "{}"); } return d; }
const run = (s, env) => spawnSync(process.execPath, ["--no-warnings", STORE], { encoding: "utf8", env: { PATH: `${s.bin}:${process.env.PATH}`, HOME: process.env.HOME, GITHUB_RUN_ID: "42", GITHUB_RUN_ATTEMPT: "1", VH_SEGMENT: "1", ...env } });
const noLeak = (r) => { const o = r.stdout + r.stderr; for (const c of ["CANARYKEYMATERIAL", "PRIVATE KEY", CANARY_ODDS, "owner/store"]) assert.ok(!o.includes(c), `leak ${c}`); };

test("S1 保存先か鍵が未設定なら何もしない（git を呼ばない）", () => {
  const s = shim(); const r = run(s, { VH_OUT_DIR: outDir() });
  assert.equal(r.status, 0); assert.equal(r.stdout.trim(), "VH_STORE_SKIPPED exit=0"); assert.equal(s.read(), "");
});
test("S2 台帳が空なら書かない", () => {
  const s = shim(); const r = run(s, { VH_OUT_DIR: outDir(false), VH_STORE_REPO: "owner/store", VH_STORE_KEY: KEY });
  assert.equal(r.stdout.trim(), "VH_STORE_SKIPPED exit=0"); assert.equal(s.read(), "");
});
test("S3 （合成）SSH・ホスト鍵固定で clone→add→commit→push を1回ずつ、鍵は 600 で作り終了時に消す", () => {
  const s = shim(); const r = run(s, { VH_OUT_DIR: outDir(), VH_STORE_REPO: "owner/store", VH_STORE_KEY: KEY });
  assert.equal(r.status, 0); assert.equal(r.stdout.trim(), "VH_STORE_DONE files=2 exit=0"); noLeak(r);
  const log = s.read(); const args = log.split("\n").filter((l) => l.startsWith("ARGS ")).map((l) => l.slice(5).split(" ").find((w) => ["clone", "add", "commit", "push"].includes(w)));
  assert.deepEqual(args, ["clone", "add", "commit", "push"]);
  assert.match(log, /ARGS clone -q --depth 1 git@github\.com:owner\/store\.git /);
  assert.match(log, /SSH ssh -i \S+ -o IdentitiesOnly=yes -o UserKnownHostsFile=\S+ -o StrictHostKeyChecking=yes -o BatchMode=yes/);
  const km = log.match(/KEYMODE (\d+) (\S+)/); assert.equal(km[1], "600"); assert.ok(!existsSync(km[2]), "鍵ファイルは残さない");
  assert.match(log, /ARGS -C \S+ add -- observations\/\d{4}-\d{2}-\d{2}\/seg1\/42-1/); assert.ok(!/force|-f\b/.test(log));
});
test("S4 同じ場所が既にあれば書かない（上書きなし）", () => {
  const s = shim("", "observations"); const d = outDir();
  // 保存先に今日の seg1/42-1 があると仮定するため、clone 直後に同じパスを作る
  const date = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const s2 = shim("", `observations/${date}/seg1/42-1`);
  const r = run(s2, { VH_OUT_DIR: d, VH_STORE_REPO: "owner/store", VH_STORE_KEY: KEY });
  assert.equal(r.status, 3); assert.equal(r.stdout.trim(), "VH_STORE_EXISTS exit=3"); assert.ok(!/ push/.test(s2.read()));
});
test("S5 push に失敗しても再試行しない（7）", () => {
  const s = shim("push"); const r = run(s, { VH_OUT_DIR: outDir(), VH_STORE_REPO: "owner/store", VH_STORE_KEY: KEY });
  assert.equal(r.status, 7); assert.equal(r.stdout.trim(), "VH_STORE_FAILED exit=7"); noLeak(r);
  assert.equal((s.read().match(/ push /g) || []).length, 1);
});
test("S6 clone に失敗したら止まる（7）、鍵ファイルは残さない", () => {
  const s = shim("clone"); const r = run(s, { VH_OUT_DIR: outDir(), VH_STORE_REPO: "owner/store", VH_STORE_KEY: KEY });
  assert.equal(r.status, 7); noLeak(r); const km = s.read().match(/KEYMODE \d+ (\S+)/); assert.ok(km && !existsSync(km[1]));
});
test("S7 保存先の名前やセグメントが不正なら git を呼ばない", () => {
  for (const env of [{ VH_STORE_REPO: "owner/store;rm -rf /" }, { VH_STORE_REPO: "x" }, { VH_STORE_REPO: "owner/store", VH_SEGMENT: "3" }]) {
    const s = shim(); const r = run(s, { VH_OUT_DIR: outDir(), VH_STORE_KEY: KEY, ...env });
    assert.equal(r.status, 2); assert.equal(s.read(), "");
  }
});
