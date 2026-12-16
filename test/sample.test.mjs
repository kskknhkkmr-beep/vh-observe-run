import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { selectSamples, validateEvidence } from "../adapter/src/sample.mjs";
import { Ledger, verify } from "../adapter/src/ledger.mjs";
import { tmp, config } from "./helpers.mjs";
const BIN = new URL("../adapter/bin/sample.mjs", import.meta.url).pathname;
const rule = () => config().sample_rule;
const rosterRec = (ids) => ({ type: "roster_snapshot", body: { races: ids.map((race_id) => ({ race_id })) } });
const obsLedger = (ids) => { const d = tmp(); const p = join(d, "ledger.jsonl"); const l = new Ledger(p, "t", { now: () => Date.parse("2099-01-03T09:00:00Z") }); l.append("roster_snapshot", { races: ids.map((race_id) => ({ race_id })) }); return p; };
const run = (args, env) => spawnSync(process.execPath, ["--no-warnings", BIN, ...args], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env } });
const ev = (o = {}) => ({ race_id: "209901010111", item: "win_payout_yen", jra_value: 350, source_value: 350, checked_by: "umi", checked_at: "2099-01-03T17:00:00+09:00", ...o });

test("P1 選定は決まった規則だけ（第11レース）。重複なし・昇順", () => {
  assert.deepEqual(selectSamples([rosterRec(["209901020111", "209901010111", "209901010110", "209901010111"]), { type: "odds_snapshot" }], rule()), ["209901010111", "209901020111"]);
});
test("P2 人が読んだ値の記録は、項目・型・選定済みのレースを厳密に確かめる", () => {
  const sel = ["209901010111"];
  assert.deepEqual(validateEvidence(ev(), rule(), sel), { ...ev(), match: true });
  assert.equal(validateEvidence(ev({ source_value: 360 }), rule(), sel).match, false);
  assert.equal(validateEvidence(ev({ source_value: null }), rule(), sel).match, null);
  for (const bad of [ev({ race_id: "209901010110" }), ev({ item: "odds" }), ev({ jra_value: 3.5 }), ev({ checked_by: "kuro" }), ev({ checked_at: "昨日" }), { ...ev(), extra: 1 }, ev({ jra_value: "350" })])
    assert.equal(validateEvidence(bad, rule(), sel), null);
});
test("P3 select は選定一覧を連鎖ハッシュ台帳に追記し、同じレースを二度選ばない", () => {
  const out = join(tmp(), "sample.jsonl"); const src = obsLedger(["209901010111", "209901010105"]);
  let r = run(["select"], { VH_SAMPLE_LEDGER: out, VH_OBS_LEDGER: src }); assert.equal(r.status, 0); assert.equal(r.stdout.trim(), "VH_SAMPLE_SELECTED selected=1 exit=0");
  r = run(["select"], { VH_SAMPLE_LEDGER: out, VH_OBS_LEDGER: src }); assert.equal(r.stdout.trim(), "VH_SAMPLE_SELECTED selected=0 exit=0");
  assert.ok(verify(out).ok); assert.ok(!r.stdout.includes("209901010111"), "レースIDもログに出さない");
});
test("P4 record は全件が正しいときだけ追記し、1件でも不正なら何も書かない", () => {
  const out = join(tmp(), "sample.jsonl"); const src = obsLedger(["209901010111"]); run(["select"], { VH_SAMPLE_LEDGER: out, VH_OBS_LEDGER: src });
  const before = readFileSync(out, "utf8"); const f = join(tmp(), "e.json");
  writeFileSync(f, JSON.stringify([ev(), ev({ race_id: "209901010105" })]));
  let r = run(["record"], { VH_SAMPLE_LEDGER: out, VH_EVIDENCE_FILE: f }); assert.equal(r.status, 3); assert.equal(r.stdout.trim(), "VH_SAMPLE_REJECTED rejected=1 exit=3"); assert.equal(readFileSync(out, "utf8"), before);
  writeFileSync(f, JSON.stringify([ev(), ev({ item: "winner_horse_number", jra_value: 3, source_value: 3 })]));
  r = run(["record"], { VH_SAMPLE_LEDGER: out, VH_EVIDENCE_FILE: f }); assert.equal(r.status, 0); assert.equal(r.stdout.trim(), "VH_SAMPLE_RECORDED recorded=2 exit=0");
  const recs = readFileSync(out, "utf8").trim().split("\n").map((l) => JSON.parse(l)); assert.deepEqual(recs.map((x) => x.type), ["sample_selection", "sample_check", "sample_check"]); assert.ok(verify(out).ok);
});
test("P5 改ざんされた照合台帳には追記しない", () => {
  const out = join(tmp(), "sample.jsonl"); const src = obsLedger(["209901010111"]); run(["select"], { VH_SAMPLE_LEDGER: out, VH_OBS_LEDGER: src });
  writeFileSync(out, readFileSync(out, "utf8").replace("209901010111", "209901010112"));
  const f = join(tmp(), "e.json"); writeFileSync(f, JSON.stringify([ev()]));
  const r = run(["record"], { VH_SAMPLE_LEDGER: out, VH_EVIDENCE_FILE: f }); assert.equal(r.status, 3); assert.equal(r.stdout.trim(), "VH_LEDGER_INVALID exit=3");
});
