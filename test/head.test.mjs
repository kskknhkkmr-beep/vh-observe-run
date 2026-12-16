import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { validateHead } from "../adapter/src/headfmt.mjs";
import { Ledger } from "../adapter/src/ledger.mjs";
import { setSink } from "../adapter/src/log.mjs";
import { runSegment } from "../adapter/src/run.mjs";
import { tmp, config, simClock, race, simTransport, CANARY_ODDS } from "./helpers.mjs";
const HEAD = new URL("../adapter/bin/head.mjs", import.meta.url).pathname;
const OBS = new URL("../adapter/bin/observe.mjs", import.meta.url).pathname;
const H64 = "a".repeat(64);
const repo = () => { const d = tmp(); execFileSync("git", ["-C", d, "init", "-q"]); writeFileSync(join(d, "heads.jsonl"), ""); execFileSync("git", ["-C", d, "-c", "user.name=t", "-c", "user.email=t@t", "add", "."]); execFileSync("git", ["-C", d, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"]); return d; };
const runHead = (d, seq, hash, run) => spawnSync(process.execPath, ["--no-warnings", HEAD], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME, HEAD_SEQ: seq, HEAD_HASH: hash, HEAD_RUN: run, VH_HEAD_DIR: d } });
const commits = (d) => Number(execFileSync("git", ["-C", d, "rev-list", "--count", "HEAD"], { encoding: "utf8" }));

test("H1 ヘッドの形式は seq・64桁hash・run_id だけを通す", () => {
  assert.deepEqual(validateHead("12", H64, "123-1"), { seq: 12, hash: H64, run_id: "123-1" });
  for (const [s, h, r] of [["7.5", H64, "1-1"], ["1\nhead_hash=x", H64, "1-1"], ["1", "A".repeat(64), "1-1"], ["1", H64 + "0", "1-1"], ["1", H64, "x-1"], ["1", H64, CANARY_ODDS], ["01", H64, "1-1"]])
    assert.equal(validateHead(s, h, r), null);
});
test("H2 head.mjs は1行だけ追記してコミットし、出力は許可コードだけ", () => {
  const d = repo(); const r = runHead(d, "3", H64, "99-1");
  assert.equal(r.status, 0); assert.equal((r.stdout + r.stderr).trim(), "VH_RUN_END exit=0");
  assert.equal(readFileSync(join(d, "heads.jsonl"), "utf8"), JSON.stringify({ seq: 3, hash: H64, run_id: "99-1" }) + "\n"); assert.equal(commits(d), 2);
});
test("H3 巻き戻ったヘッドと不正な形式は記録しない", () => {
  const d = repo(); runHead(d, "5", H64, "1-1"); const before = readFileSync(join(d, "heads.jsonl"), "utf8");
  assert.equal(runHead(d, "4", "b".repeat(64), "2-1").status, 3);
  assert.equal(runHead(d, "6", "zz", "3-1").status, 2);
  assert.equal(readFileSync(join(d, "heads.jsonl"), "utf8"), before); assert.equal(commits(d), 2);
});
test("H4 head.mjs に force push の経路がない", () => {
  const src = readFileSync(HEAD, "utf8"); for (const bad of [/force/, /"-f"/, /\+HEAD/, /--mirror/, /--delete/]) assert.ok(!bad.test(src), `${bad}`);
});
test("H5 外部ヘッドと合わない台帳には追記せず止まる", async () => {
  setSink(() => {}); const d = tmp(); const p = join(d, "ledger.jsonl"); const l = new Ledger(p, "t", simClock("2099-01-03T09:00:00+09:00")); l.append("x", {}); l.append("x", {});
  const before = readFileSync(p, "utf8"); const clock = simClock("2099-01-03T09:00:00+09:00");
  const code = await runSegment({ config: config(), segmentId: 1, date: "2099-01-03", transport: simTransport({ clock, races: [race("209901010101", "2099-01-03T10:05:00+09:00")] }), clock, outDir: d, runId: "t", externalHead: { seq: 2, hash: H64 } });
  assert.equal(code, 3); assert.equal(readFileSync(p, "utf8"), before);
});
test("H6 observe が次のジョブへ渡すのは、形式どおりの seq・hash・run_id の3行だけ", async () => {
  setSink(() => {}); const d = tmp(); const out = join(d, "gh_output"); writeFileSync(out, ""); process.env.GITHUB_OUTPUT = out;
  const clock = simClock("2099-01-03T09:00:00+09:00");
  await runSegment({ config: config(), segmentId: 1, date: "2099-01-03", transport: simTransport({ clock, races: [race("209901010101", "2099-01-03T10:05:00+09:00", 3, true)], oddsText: CANARY_ODDS }), clock, outDir: d, runId: "55-1" });
  delete process.env.GITHUB_OUTPUT;
  const lines = readFileSync(out, "utf8").split("\n").filter(Boolean);
  assert.equal(lines.length, 3); assert.match(lines[0], /^head_seq=\d+$/); assert.match(lines[1], /^head_hash=[0-9a-f]{64}$/); assert.equal(lines[2], "head_run=55-1");
  assert.ok(!readFileSync(out, "utf8").includes(CANARY_ODDS));
});
test("H7 vh-head の最新行が壊れていれば、observe は追記せず止まる", () => {
  const d = tmp(); const hf = join(d, "heads.jsonl"); writeFileSync(hf, '{"seq":1,"hash":"zz"}\n');
  const r = spawnSync(process.execPath, ["--no-warnings", OBS], { encoding: "utf8", env: { ...process.env, VH_SEGMENT: "1", VH_OUT_DIR: join(d, "o"), VH_HEAD_FILE: hf } });
  assert.equal(r.status, 3); assert.equal((r.stdout + r.stderr).trim(), "VH_LEDGER_INVALID exit=3"); assert.ok(!existsSync(join(d, "o", "ledger.jsonl")));
});
