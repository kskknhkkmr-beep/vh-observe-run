import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRaceList, parseShutuba, buildRoster, probeCandidates } from "../adapter/src/sources.mjs";
import { liveTransport, decodeBody } from "../adapter/src/transport.mjs";
import { runSegment } from "../adapter/src/run.mjs";
import { setSink } from "../adapter/src/log.mjs";
import { tmp, config, simClock, readLedger, oddsRaw } from "./helpers.mjs";

// すべて合成データ（架空の2099年・架空ID・架空の馬）。実在のページ・データは使わない。
const D = "2099-01-03"; // 土曜
const row = (waku, num, id) => `<tr class="HorseList"><td class="Waku${waku}">${num}</td><td><a id="db_${id}" href="#"><span>合成馬${num}のデータベース</span></a></td><dd class="Jockey"><a href="/jockey/00001/"><em>騎手</em></a></dd></tr>`;
const shutuba = (time, rows, extra = "") => `<html><head><meta charset="UTF-8"></head><body><h1>合成ステークス</h1>${extra}<div>${time}発走 / 芝1600m</div><table>${rows.join("")}</table></body></html>`;
const list = (ids, venues = []) => `<html><body>${ids.map((i) => `<a href="/race/${i}/">R</a>`).join("")}${venues.map((v) => `<a href="/race/sum/${v}/20990103/">会場</a>`).join("")}</body></html>`;

test("N1 レース一覧から12桁の race_id を重複なく拾う", () => {
  const r = parseRaceList(list(["209906010111", "209906010101", "209906010101"]));
  assert.deepEqual(r.ids, ["209906010101", "209906010111"]);
});
test("N2 race_id が無い一覧では会場コードを拾う", () => {
  assert.deepEqual(parseRaceList(list([], ["06", "09", "06"])), { ids: [], venues: ["06", "09"] });
});
test("N3 出馬表：発走時刻（JST の ISO）と、行の Waku セルの馬番・馬IDだけを読む。並び順に依存しない", () => {
  const r = parseShutuba(shutuba("１５：４０".replace(/：/, ":"), [row(2, 3, "2099100003"), row(1, 1, "2099100001"), row(1, 2, "2099100002")]), "209906010111", D);
  assert.equal(r.post_time, "2099-01-03T15:40:00+09:00");
  assert.deepEqual(r.horses, [{ horse_number: 1, horse_id: "2099100001" }, { horse_number: 2, horse_id: "2099100002" }, { horse_number: 3, horse_id: "2099100003" }]);
  assert.equal(r.entries_pending, false);
  assert.equal(JSON.stringify(r).includes("合成馬"), false, "馬名は持たない");
});
test("N4 出馬表：馬番が重複したら解析異常として馬一覧を出さない", () => {
  const r = parseShutuba(shutuba("10:05", [row(1, 1, "2099100001"), row(1, 1, "2099100009")]), "209906010101", D);
  assert.deepEqual(r.horses, []); assert.equal(r.entries_pending, true);
});
test("N5 出馬表：未発表（馬行なし）・時刻なし・不正な入力を区別する", () => {
  assert.equal(parseShutuba(shutuba("10:05", []), "209906010101", D).entries_pending, true);
  assert.equal(parseShutuba("<html>no time</html>", "209906010101", D).post_time, null);
  assert.equal(parseShutuba("x", "bad", D), null);
});
test("N6 探索候補：土曜は奇数日目・日曜は偶数日目、照合用の日付文字列", () => {
  const s = probeCandidates("2099-01-03", "06"); assert.equal(s.prefixes[0], "2099060101"); assert.equal(s.dateText, "1月3日");
  assert.equal(probeCandidates("2099-01-04", "06").prefixes[0], "2099060102");
});

const resp = (body, { status = 200, ct = "text/html; charset=utf-8" } = {}) => ({ ok: status < 400, status, headers: { get: () => ct }, arrayBuffer: async () => (body instanceof Uint8Array ? body : new TextEncoder().encode(body)).buffer });
const SITE = (pages) => { const calls = []; return { calls, fetch: async (url, opt) => { calls.push({ url, opt }); const p = pages(url); if (!p) return resp("", { status: 404 }); return p; } }; };
const live = (site, extra = {}) => { let now = 0; const t = liveTransport({ ...config(), live_fetch_enabled: true, ...extra }, { fetch: site.fetch, now: () => now, sleep: async (ms) => { now += ms; } }); return t; };

test("N7 出走表：一覧→各出馬表の順に読み、発走時刻と馬が揃ったレースだけを返す。名乗りは設定どおり（スマホ版のページだけ user_agent_sp）", async () => {
  const site = SITE((u) => {
    if (u.includes("/race/list/20990103/")) return resp(list(["209906010101", "209906010102"]));
    if (u.endsWith("race_id=209906010101")) return resp(shutuba("10:05", [row(1, 1, "2099100001"), row(2, 2, "2099100002")]));
    if (u.endsWith("race_id=209906010102")) return resp(shutuba("10:35", [])); // 未発表 → 除外
  });
  const r = await live(site).getRoster(D);
  assert.deepEqual(r.races.map((x) => x.race_id), ["209906010101"]);
  assert.equal(r.races[0].post_time, "2099-01-03T10:05:00+09:00");
  assert.equal(site.calls.length, 3);
  for (const c of site.calls) { assert.equal(c.opt.headers["User-Agent"], /\/\/race\.sp\./.test(c.url) ? config().user_agent_sp : config().user_agent); assert.equal(c.opt.redirect, "error"); }
});
test("N8 出走表：一覧に ID が無い日は、会場ごとに 11R を探して開催日を特定する（見つかったら探索をやめる）", async () => {
  const site = SITE((u) => {
    if (u.includes("/race/list/")) return resp(list([], ["06"]));
    if (u.endsWith("race_id=209906010311")) return resp(shutuba("15:40", [row(1, 1, "2099100001")], "<p>1月3日（土）</p>"));
    if (/race_id=2099060103\d\d$/.test(u)) return resp(shutuba("10:05", [row(1, 1, "2099100001")]));
  });
  const r = await live(site).getRoster(D);
  assert.equal(r.races.length, 12);
  assert.ok(site.calls.findIndex((c) => c.url.endsWith("race_id=209906010311")) < 4, "1回目・3日目まで探して止まる");
});
test("N9 拒否（403/429）を受けたら ACCESS_DENIED。その後は一切通信しない（再試行・迂回なし）", async () => {
  const site = SITE((u) => (u.includes("/race/list/") ? resp("", { status: 403 }) : resp("x")));
  const t = live(site);
  await assert.rejects(t.getRoster(D), (e) => e.code === "ACCESS_DENIED");
  await assert.rejects(t.getWinOddsRaw("209906010101"), (e) => e.code === "ACCESS_DENIED");
  assert.equal(site.calls.length, 1);
  const s2 = SITE(() => resp("", { status: 429 })); const t2 = live(s2);
  await assert.rejects(t2.getWinOddsRaw("209906010101"), (e) => e.code === "ACCESS_DENIED"); assert.equal(s2.calls.length, 1);
});
test("N10 探索中の 404 は読み飛ばすが、拒否は探索中でも即座に止める", async () => {
  let n = 0;
  const site = SITE((u) => { if (u.includes("/race/list/")) return resp(list([], ["06"])); n++; return n === 2 ? resp("", { status: 403 }) : null; });
  await assert.rejects(live(site).getRoster(D), (e) => e.code === "ACCESS_DENIED");
  assert.equal(site.calls.length, 3);
});
test("N11 EUC-JP のページ（DB）を正しく読む", () => {
  const euc = new Uint8Array([0x3c, 0x6d, 0x65, 0x74, 0x61, 0x20, 0x63, 0x68, 0x61, 0x72, 0x73, 0x65, 0x74, 0x3d, 0x45, 0x55, 0x43, 0x2d, 0x4a, 0x50, 0x3e, 0xa4, 0xa2]); // <meta charset=EUC-JP>あ
  assert.ok(decodeBody(euc).endsWith("あ"));
  assert.equal(decodeBody(new TextEncoder().encode("い"), "text/html; charset=utf-8"), "い");
});
test("N12 名乗りが観測用の形式でも Chrome の形式でもない（崩れた形など）なら、通信せずに止まる", async () => {
  const site = SITE(() => resp("x"));
  const t = live(site, { user_agent: "Mozilla/5.0 (Windows NT 10.0) Chrome/124.0" });
  await assert.rejects(t.getWinOddsRaw("209906010101"), (e) => e.code === "SOURCE_UNSET"); assert.equal(site.calls.length, 0);
});
test("N13 観測ジョブ：オッズ取得で拒否されたら、その場で終了（exit 5）。台帳に拒否を残し、以後取りに行かない", async () => {
  const lines = []; setSink((l) => lines.push(l)); const dir = tmp();
  const clock = simClock("2099-01-03T09:00:00+09:00");
  const races = [{ race_id: "209906010101", post_time: "2099-01-03T10:05:00+09:00", horses: [{ horse_number: 1, horse_id: "S1" }] },
                 { race_id: "209906010102", post_time: "2099-01-03T10:35:00+09:00", horses: [{ horse_number: 1, horse_id: "S2" }] }];
  let odds = 0;
  const transport = { getRoster: async () => ({ races }), getPostTime: async (id) => races.find((r) => r.race_id === id).post_time,
    getWinOddsRaw: async () => { odds++; if (odds === 2) throw Object.assign(new Error("ACCESS_DENIED"), { code: "ACCESS_DENIED" }); return oddsRaw(1); } };
  const code = await runSegment({ config: config(), segmentId: 1, date: D, transport, clock, outDir: dir, runId: "t" });
  setSink((l) => process.stdout.write(l + "\n"));
  assert.equal(code, 5); assert.equal(odds, 2);
  const led = readLedger(dir); assert.equal(led.at(-1).type ?? led.at(-1).kind ?? led.at(-1).event, "access_denied");
  assert.ok(lines.includes("VH_ACCESS_DENIED exit=5"));
});
test("N14 （v0.4.1）試運転（maxRaces=1）は、窓がまだ始まっていない最初の1レースだけを観測する", async () => {
  setSink(() => {}); const dir = tmp();
  const clock = simClock("2099-01-03T10:00:00+09:00"); // 10:05 発走の窓（09:59）は過ぎている
  const races = ["10:05", "10:35", "11:05"].map((t, i) => ({ race_id: `20990601010${i + 1}`, post_time: `2099-01-03T${t}:00+09:00`, horses: [{ horse_number: 1, horse_id: `S${i}` }] }));
  const seen = [];
  const transport = { getRoster: async () => ({ races }), getPostTime: async (id) => races.find((r) => r.race_id === id).post_time,
    getWinOddsRaw: async (id) => { seen.push(id); return oddsRaw(1); } };
  assert.equal(await runSegment({ config: config(), segmentId: 1, date: D, transport, clock, outDir: dir, runId: "trial-t", maxRaces: 1 }), 0);
  setSink((l) => process.stdout.write(l + "\n"));
  assert.deepEqual([...new Set(seen)], ["209906010102"]); assert.equal(seen.length, config().poll_offsets_sec.length);
});
