import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { validateHead } from "../adapter/src/headfmt.mjs";
import { liveTransport } from "../adapter/src/transport.mjs";
import { runSegment } from "../adapter/src/run.mjs";
import { setSink } from "../adapter/src/log.mjs";
import { tmp, config, simClock, readLedger, oddsRaw, CANARY_ODDS } from "./helpers.mjs";

// v0.4.2 の試験。すべて合成データで、通信は偽の fetch だけ（実在のサイトには一切つながない）。
const H64 = "a".repeat(64);
const D = "2099-01-03";
const HEAD = new URL("../adapter/bin/head.mjs", import.meta.url).pathname;
const repo = () => { const d = tmp(); execFileSync("git", ["-C", d, "init", "-q"]); writeFileSync(join(d, "heads.jsonl"), ""); execFileSync("git", ["-C", d, "-c", "user.name=t", "-c", "user.email=t@t", "add", "."]); execFileSync("git", ["-C", d, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"]); return d; };
const runHead = (d, run) => spawnSync(process.execPath, ["--no-warnings", HEAD], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME, HEAD_SEQ: "3", HEAD_HASH: H64, HEAD_RUN: run, VH_HEAD_DIR: d } });
const liveCfg = () => ({ ...config(), live_fetch_enabled: true });
const fakeFetch = (status) => { const calls = []; const f = async (url) => { calls.push(url); return { status, ok: status >= 200 && status < 300, headers: { get: () => "" }, arrayBuffer: async () => new TextEncoder().encode("x").buffer }; }; f.calls = calls; return f; };

test("V1 試運転の run_id（trial-<数字>-<数字>）を head が通す。通常の run_id もそのまま通る", () => {
  assert.deepEqual(validateHead("3", H64, "trial-50418941355-1"), { seq: 3, hash: H64, run_id: "trial-50418941355-1" });
  assert.deepEqual(validateHead("3", H64, "50418941355-1"), { seq: 3, hash: H64, run_id: "50418941355-1" });
});
test("V2 trial- に似た不正な形は、これまでどおり弾く", () => {
  for (const r of ["trial-x-1", "trial--1", "trial-1", "Trial-1-1", "TRIAL-1-1", "xtrial-1-1", "trial-trial-1-1", "trial-1-1\nhead_hash=x", " trial-1-1", "trial-1-1 ", "trial-" + "1".repeat(21) + "-1", "trial-1-1234", "local-0", "trial-local-0", CANARY_ODDS])
    assert.equal(validateHead("3", H64, r), null, JSON.stringify(r));
});
test("V3 head.mjs：試運転の run_id で1行だけ追記して exit 0（今回の exit 2 が起きない）", () => {
  const d = repo(); const r = runHead(d, "trial-50418941355-1");
  assert.equal(r.status, 0); assert.equal((r.stdout + r.stderr).trim(), "VH_RUN_END exit=0");
  assert.equal(readFileSync(join(d, "heads.jsonl"), "utf8"), JSON.stringify({ seq: 3, hash: H64, run_id: "trial-50418941355-1" }) + "\n");
});
for (const status of [401, 403, 429]) {
  test(`V4 拒否 ${status}：番号を持って止まり、以後は一切通信しない（再試行・迂回なし）`, async () => {
    const f = fakeFetch(status); const t = liveTransport(liveCfg(), { fetch: f, sleep: async () => {} });
    await assert.rejects(t.getWinOddsRaw("209906010101"), (e) => e.code === "ACCESS_DENIED" && e.status === status);
    await assert.rejects(t.getWinOddsRaw("209906010102"), (e) => e.code === "ACCESS_DENIED" && e.status === status);
    await assert.rejects(t.getRoster(D), (e) => e.code === "ACCESS_DENIED" && e.status === status);
    assert.equal(f.calls.length, 1);
  });
  test(`V5 拒否 ${status}：台帳に http_status=${status} を残し、ログは番号と終了コードだけ（exit 5）`, async () => {
    const lines = []; setSink((l) => lines.push(l)); const dir = tmp();
    const clock = simClock("2099-01-03T09:00:00+09:00");
    const races = [{ race_id: "209906010101", post_time: "2099-01-03T10:05:00+09:00", horses: [{ horse_number: 1, horse_id: "S1" }] }];
    const transport = { getRoster: async () => { throw Object.assign(new Error("ACCESS_DENIED"), { code: "ACCESS_DENIED", status }); }, getPostTime: async () => races[0].post_time, getWinOddsRaw: async () => oddsRaw(1) };
    const code = await runSegment({ config: config(), segmentId: 1, date: D, transport, clock, outDir: dir, runId: "trial-1-1" });
    setSink((l) => process.stdout.write(l + "\n"));
    assert.equal(code, 5);
    const last = readLedger(dir).at(-1);
    assert.equal(last.type ?? last.kind ?? last.event, "access_denied");
    assert.equal(JSON.stringify(last).includes(`"http_status":${status}`), true);
    assert.deepEqual(lines.filter((l) => l.startsWith("VH_ACCESS_DENIED")), [`VH_ACCESS_DENIED status=${status} exit=5`]);
  });
}
test("V6 番号が分からない・想定外の値なら http_status は null、ログは従来どおり exit=5 だけ", async () => {
  for (const status of [undefined, 500, "403", 403.5]) {
    const lines = []; setSink((l) => lines.push(l)); const dir = tmp();
    const clock = simClock("2099-01-03T09:00:00+09:00");
    const transport = { getRoster: async () => { throw Object.assign(new Error("ACCESS_DENIED"), status === undefined ? { code: "ACCESS_DENIED" } : { code: "ACCESS_DENIED", status }); }, getPostTime: async () => null, getWinOddsRaw: async () => oddsRaw(1) };
    const code = await runSegment({ config: config(), segmentId: 1, date: D, transport, clock, outDir: dir, runId: "1-1" });
    setSink((l) => process.stdout.write(l + "\n"));
    assert.equal(code, 5);
    assert.equal(JSON.stringify(readLedger(dir).at(-1)).includes('"http_status":null'), true);
    assert.deepEqual(lines.filter((l) => l.startsWith("VH_ACCESS_DENIED")), ["VH_ACCESS_DENIED exit=5"]);
  }
});
test("V7 定時実行の設定（live_fetch_enabled=false）では、これまでどおり一切通信しない", async () => {
  const f = fakeFetch(200); const t = liveTransport(config(), { fetch: f });
  assert.equal(config().live_fetch_enabled, false);
  await assert.rejects(t.getWinOddsRaw("209906010101"), (e) => e.code === "LIVE_DISABLED");
  assert.equal(f.calls.length, 0);
});
