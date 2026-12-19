import { test } from "node:test";
import assert from "node:assert/strict";
import { liveTransport, fillUrl } from "../adapter/src/transport.mjs";
import { runSegment } from "../adapter/src/run.mjs";
import { setSink } from "../adapter/src/log.mjs";
import { tmp, config, simClock, readLedger } from "./helpers.mjs";
const SRC = { win_odds_url: "https://example.invalid/odds?race_id={race_id}", roster_url: "https://example.invalid/list?d={yyyymmdd}", post_time_url: "https://example.invalid/race?race_id={race_id}" };
const P = { roster: async (get, d) => ({ races: [], text: await get("list", { date: d }), d }), postTime: async (get, id) => get("shutuba", { race_id: id }) };
const UA = "vh-observe/0.4.0 (+https://github.com/example/example)";
const fake = (respond) => { const calls = []; return { calls, fetch: async (url, opt) => { calls.push({ url, opt }); return respond(url); } }; };
const ok = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => "text/html; charset=utf-8" }, arrayBuffer: async () => new TextEncoder().encode(body).buffer });
const rej = (p, code) => p.then(() => assert.fail("must reject"), (e) => assert.equal(e.code, code));

test("T1 実取得無効（既定）では、どの経路も通信しない", async () => {
  const f = fake(() => ok("x")); const t = liveTransport(config(), { fetch: f.fetch, parsers: P });
  assert.equal(t.live, false);
  await rej(t.getRoster("2099-01-03"), "LIVE_DISABLED"); await rej(t.getPostTime("209901010101"), "LIVE_DISABLED"); await rej(t.getWinOddsRaw("209901010101"), "LIVE_DISABLED");
  assert.equal(f.calls.length, 0);
});
test("T2 有効にしても取得先 URL が未設定なら通信しない（SOURCE_UNSET）", async () => {
  const f = fake(() => ok("x")); const t = liveTransport({ ...config(), live_fetch_enabled: true, source: {} }, { fetch: f.fetch, parsers: P });
  await rej(t.getWinOddsRaw("209901010101"), "SOURCE_UNSET"); assert.equal(f.calls.length, 0);
});
test("T3 有効・URL 設定済みでも、出走表と発走時刻の解析器が未実装なら通信しない", async () => {
  const f = fake(() => ok("x")); const t = liveTransport({ ...config(), live_fetch_enabled: true, source: SRC, user_agent: UA }, { fetch: f.fetch, parsers: { roster: null, postTime: null } });
  await rej(t.getRoster("2099-01-03"), "SOURCE_UNSET"); assert.equal(f.calls.length, 0);
});
test("T4 （合成）すべて揃えば、URL を埋めて1回だけ取得し、本文をそのまま返す", async () => {
  const f = fake(() => ok("RAW")); let now = 0;
  const t = liveTransport({ ...config(), live_fetch_enabled: true, source: SRC, user_agent: UA }, { fetch: f.fetch, parsers: P, now: () => now, sleep: async (ms) => { now += ms; } });
  assert.equal(await t.getWinOddsRaw("209901010101"), "RAW");
  assert.equal(f.calls[0].url, "https://example.invalid/odds?race_id=209901010101"); assert.equal(f.calls[0].opt.redirect, "error");
  assert.equal((await t.getRoster("2099-01-03")).d, "2099-01-03"); assert.equal(f.calls[1].url, "https://example.invalid/list?d=20990103");
  assert.equal(await t.getPostTime("209901010103"), "RAW"); assert.equal(f.calls[2].url, "https://example.invalid/race?race_id=209901010103");
});
test("T5 （合成）連続の取得は最小間隔（1秒以上）を空ける", async () => {
  const f = fake(() => ok("R")); let now = 0; const waits = [];
  const t = liveTransport({ ...config(), live_fetch_enabled: true, source: SRC, user_agent: UA, min_request_interval_ms: 10 }, { fetch: f.fetch, parsers: P, now: () => now, sleep: async (ms) => { waits.push(ms); now += ms; } });
  await t.getWinOddsRaw("209901010101"); await t.getWinOddsRaw("209901010102");
  assert.deepEqual(waits, [1000], "設定が1秒未満でも1秒は空ける");
});
test("T6 （合成）失敗は再試行しない（1回で FETCH_FAILED）", async () => {
  const f = fake(() => { throw new Error("net 777.7"); }); let now = 0;
  const t = liveTransport({ ...config(), live_fetch_enabled: true, source: SRC, user_agent: UA }, { fetch: f.fetch, parsers: P, now: () => now, sleep: async (ms) => { now += ms; } });
  await rej(t.getWinOddsRaw("209901010101"), "FETCH_FAILED"); assert.equal(f.calls.length, 1);
  const g = fake(() => ({ ok: false, text: async () => "" })); const u = liveTransport({ ...config(), live_fetch_enabled: true, source: SRC, user_agent: UA }, { fetch: g.fetch, parsers: P, now: () => now, sleep: async (ms) => { now += ms; } });
  await rej(u.getWinOddsRaw("209901010101"), "FETCH_FAILED"); assert.equal(g.calls.length, 1);
});
test("T7 不正な race_id・https 以外の URL では通信しない", async () => {
  assert.throws(() => fillUrl(SRC.win_odds_url, { race_id: "2099../x" }), (e) => e.code === "BAD_INPUT");
  assert.throws(() => fillUrl("http://example.invalid/{race_id}", { race_id: "209901010101" }), (e) => e.code === "SOURCE_UNSET");
});
test("T8 観測ジョブは SOURCE_UNSET を正常終了（0）とし、台帳に何も書かない", async () => {
  const lines = []; setSink((l) => lines.push(l)); const dir = tmp();
  const t = liveTransport({ ...config(), live_fetch_enabled: true, source: {} }, {});
  assert.equal(await runSegment({ config: config(), segmentId: 1, date: "2099-01-03", transport: t, clock: simClock("2099-01-03T09:00:00+09:00"), outDir: dir, runId: "t" }), 0);
  assert.deepEqual(lines, ["VH_RUN_START segment=1", "VH_SOURCE_UNSET exit=0"]); assert.equal(readLedger(dir).length, 0);
  setSink((l) => process.stdout.write(l + "\n"));
});
test("T9 同梱の設定は、実取得無効のまま。取得先は netkeiba の3経路（https のみ）、名乗りは Chrome の形式（v0.4.3 オーナー決定）", async () => {
  const c = config(); assert.equal(c.live_fetch_enabled, false); assert.equal(c.adapter_version, "0.4.3");
  assert.deepEqual(Object.keys(c.source).sort(), ["post_time_url", "roster_url", "win_odds_url"]);
  for (const u of Object.values(c.source)) assert.match(u, /^https:\/\/(db|race|race\.sp)\.netkeiba\.com\//);
  assert.equal(c.user_agent, "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36");
  assert.equal(c.user_agent_sp, "Mozilla/5.0 (Linux; Android 11; Pixel 5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36");
  const { parsers } = await import("../adapter/src/sources.mjs"); assert.equal(typeof parsers.roster, "function"); assert.equal(typeof parsers.postTime, "function");
});
