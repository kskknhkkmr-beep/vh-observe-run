import { test } from "node:test";
import assert from "node:assert/strict";
import { setSink } from "../adapter/src/log.mjs";
import { runSegment } from "../adapter/src/run.mjs";
import { tmp, config, simClock, race, simTransport, readLedger } from "./helpers.mjs";
setSink(() => {});
const T = (iso) => Date.parse(iso);
const go = async (races, opts = {}, start = "2099-01-03T09:00:00+09:00", segmentId = 1) => {
  const clock = simClock(start); const tr = simTransport({ clock, races, ...opts }); const d = tmp();
  const code = await runSegment({ config: config(), segmentId, date: "2099-01-03", transport: tr, clock, outDir: d, runId: "t" });
  return { code, tr, rec: readLedger(d) };
};
test("S1 取得は 6分前・5分45秒前・5分30秒前・5分15秒前に始まり、すべて5分前までに受領する", async () => {
  const post = "2099-01-03T10:05:00+09:00"; const { tr, rec } = await go([race("209901010101", post)]);
  assert.deepEqual(tr.calls.map((c) => (T(post) - c.at) / 1000), [360, 345, 330, 315]);
  const snaps = rec.filter((r) => r.type === "odds_snapshot"); assert.equal(snaps.length, 4);
  for (const s of snaps) { const lead = (T(post) - T(s.body.received_at)) / 1000; assert.ok(lead >= 300 && lead <= 360); assert.equal(s.body.odds_count, 3); assert.equal(s.body.roster_field_size, 3); assert.match(s.body.input_fingerprint, /^[0-9a-f]{64}$/); }
});
test("S2 締切前に観測した予定時刻の変更は新しい版として記録し、新しい窓で取得する", async () => {
  const r = race("209901010101", "2099-01-03T10:05:00+09:00"); const late = "2099-01-03T10:15:00+09:00";
  const { tr, rec } = await go([r], { postTimes: { [r.race_id]: late } });
  const vers = rec.filter((x) => x.type === "schedule_version").map((x) => x.body.post_time); assert.deepEqual(vers, [r.post_time, late]);
  assert.deepEqual(tr.calls.map((c) => (T(late) - c.at) / 1000), [360, 345, 330, 315]);
  assert.ok(rec.filter((x) => x.type === "odds_snapshot").every((x) => x.body.schedule_version === 2));
});
test("S3 変更後の窓がすでに過ぎていれば、取得しない（後付けしない）", async () => {
  const r = race("209901010101", "2099-01-03T10:05:00+09:00"); const early = "2099-01-03T09:59:30+09:00";
  const { tr, rec } = await go([r], { postTimes: { [r.race_id]: early } });
  assert.equal(tr.calls.length, 0); assert.equal(rec.filter((x) => x.type === "schedule_version").length, 2);
});
test("S4 取得の失敗は、エラーの種類だけを記録する（メッセージは残さない）", async () => {
  const r = race("209901010101", "2099-01-03T10:05:00+09:00"); const { rec } = await go([r], { failFor: new Set([r.race_id]) });
  const f = rec.filter((x) => x.type === "fetch_failed"); assert.equal(f.length, 4);
  for (const x of f) assert.deepEqual(Object.keys(x.body).sort(), ["error", "fetch_started_at", "race_id", "schedule_version"]);
});
test("S5 ロスターは予定時刻順・同時刻は12桁ID順で、窓より前に保全したかを記録する", async () => {
  const rs = [race("209901010203", "2099-01-03T10:30:00+09:00"), race("209901010102", "2099-01-03T10:30:00+09:00"), race("209901010101", "2099-01-03T10:05:00+09:00")];
  const { rec } = await go(rs, {}, "2099-01-03T10:00:00+09:00");
  const ro = rec.find((x) => x.type === "roster_snapshot").body.races;
  assert.deepEqual(ro.map((x) => x.race_id), ["209901010101", "209901010102", "209901010203"]);
  assert.deepEqual(ro.map((x) => x.captured_before_window), [false, true, true]);
});
test("S6 セグメントは窓の開始時刻で分け、重複も取りこぼしもしない", async () => {
  const rs = [race("209901010101", "2099-01-03T13:05:59+09:00"), race("209901010102", "2099-01-03T13:06:00+09:00")];
  const a = await go(rs, {}, "2099-01-03T09:00:00+09:00", 1); const b = await go(rs, {}, "2099-01-03T12:50:00+09:00", 2);
  const ids = (x) => x.rec.find((r) => r.type === "roster_snapshot").body.races.map((r) => r.race_id);
  assert.deepEqual(ids(a), ["209901010101"]); assert.deepEqual(ids(b), ["209901010102"]);
});
test("S7 予定時刻の確認ができなくても、元の版の窓で取得を続ける", async () => {
  const r = race("209901010101", "2099-01-03T10:05:00+09:00");
  const { tr } = await go([r], { postTimes: { [r.race_id]: () => { throw new Error("x"); } } });
  assert.equal(tr.calls.length, 4);
});
