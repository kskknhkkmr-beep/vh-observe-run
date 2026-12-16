import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Ledger, verify } from "../adapter/src/ledger.mjs";
import { canon, sha256 } from "../adapter/src/canon.mjs";
import { setSink } from "../adapter/src/log.mjs";
import { runSegment } from "../adapter/src/run.mjs";
import { tmp, config, simClock, race, simTransport, readLedger } from "./helpers.mjs";
const mk = (n = 4) => { const d = tmp(); const p = join(d, "ledger.jsonl"); const l = new Ledger(p, "t", simClock("2099-01-03T09:00:00+09:00")); for (let i = 0; i < n; i++) l.append("x", { i }); return { d, p, head: l.head() }; };
const lines = (p) => readFileSync(p, "utf8").split("\n").filter(Boolean);

test("G1 正常な台帳は検証を通り、外部ヘッドと一致する", () => { const { p, head } = mk(); assert.deepEqual(verify(p, head), { ok: true, head }); });
test("G2 中身の上書きを検出する", () => { const { p } = mk(); const L = lines(p); const r = JSON.parse(L[1]); r.body.i = 99; L[1] = canon(r); writeFileSync(p, L.join("\n") + "\n"); assert.equal(verify(p).reason, "hash_mismatch"); });
test("G3 途中の欠落（穴）を検出する", () => { const { p } = mk(); const L = lines(p); L.splice(2, 1); writeFileSync(p, L.join("\n") + "\n"); assert.equal(verify(p).reason, "seq_gap"); });
test("G4 末尾の欠落は外部ヘッドとの照合で検出する", () => { const { p, head } = mk(); const L = lines(p); writeFileSync(p, L.slice(0, -1).join("\n") + "\n"); assert.equal(verify(p).ok, true, "単独では検出できない"); assert.equal(verify(p, head).reason, "tail_truncated"); });
test("G5 ハッシュを再計算した偽装でも、連鎖の不整合を検出する", () => {
  const { p } = mk(); const L = lines(p); const r = JSON.parse(L[2]); r.prev_hash = "f".repeat(64);
  r.hash = sha256(canon({ seq: r.seq, prev_hash: r.prev_hash, type: r.type, recorded_at: r.recorded_at, run_id: r.run_id, body: r.body })); L[2] = canon(r);
  writeFileSync(p, L.join("\n") + "\n"); assert.equal(verify(p).reason, "prev_mismatch");
});
test("G6 末尾を差し替えた偽装（同じ件数）を外部ヘッドで検出する", () => {
  const { p, head } = mk(); const L = lines(p); const r = JSON.parse(L.at(-1)); r.body.i = 42;
  r.hash = sha256(canon({ seq: r.seq, prev_hash: r.prev_hash, type: r.type, recorded_at: r.recorded_at, run_id: r.run_id, body: r.body })); L[L.length - 1] = canon(r);
  writeFileSync(p, L.join("\n") + "\n"); assert.equal(verify(p).ok, true); assert.equal(verify(p, head).reason, "head_mismatch");
});
test("G7 壊れた台帳には追記せずに止まる（exit 3）", async () => {
  const { d, p } = mk(); const L = lines(p); L.splice(1, 1); writeFileSync(p, L.join("\n") + "\n"); const before = readFileSync(p, "utf8");
  const out = []; setSink((l) => out.push(l)); const clock = simClock("2099-01-03T09:00:00+09:00");
  const code = await runSegment({ config: config(), segmentId: 1, date: "2099-01-03", transport: simTransport({ clock, races: [race("209901010101", "2099-01-03T10:05:00+09:00")] }), clock, outDir: d, runId: "t" });
  assert.equal(code, 3); assert.equal(readFileSync(p, "utf8"), before); assert.ok(out.includes("VH_LEDGER_INVALID exit=3"));
});
test("G8 2回の実行で台帳が連鎖し、前の記録は書き換わらない", async () => {
  const d = tmp(); setSink(() => {});
  const run = async (day) => { const clock = simClock(`2099-01-0${day}T09:00:00+09:00`); return runSegment({ config: config(), segmentId: 1, date: `2099-01-0${day}`, transport: simTransport({ clock, races: [race(`20990101010${day}`, `2099-01-0${day}T10:05:00+09:00`)] }), clock, outDir: d, runId: `r${day}` }); };
  await run(3); const first = readFileSync(join(d, "ledger.jsonl"), "utf8"); const h1 = JSON.parse(readFileSync(join(d, "head.json"), "utf8"));
  await run(4); const all = readFileSync(join(d, "ledger.jsonl"), "utf8");
  assert.ok(all.startsWith(first)); assert.equal(verify(join(d, "ledger.jsonl"), h1).ok, true);
  assert.equal(readLedger(d).at(-1).seq, JSON.parse(readFileSync(join(d, "head.json"), "utf8")).seq);
});
