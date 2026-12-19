import { test } from "node:test";
import assert from "node:assert/strict";
import { probeCandidates } from "../adapter/src/sources.mjs";
import { liveTransport } from "../adapter/src/transport.mjs";
import { config } from "./helpers.mjs";

// v0.4.3 の試験。合成データと偽の fetch だけ（実在のサイトには一切つながない）。
const D = "2099-01-03"; // 土曜
const res = (body, status = 200) => ({ status, ok: status < 400, headers: { get: () => "text/html; charset=utf-8" }, arrayBuffer: async () => new TextEncoder().encode(body).buffer });
const fake = (h) => { const calls = []; const f = async (url, opt) => { calls.push({ url, opt }); return h(url) ?? res("", 404); }; f.calls = calls; return f; };
const shutuba = (time, extra = "") => `<html><body>${extra}<div>${time}発走</div><table><tr class="HorseList"><td class="Waku1">1</td><td><a id="db_2099100001" href="#">馬</a></td></tr></table></body></html>`;

test("M1 開催回は 1〜6 回まで探す（5回・6回開催の場も候補に入る）", () => {
  const { prefixes } = probeCandidates(D, "06");
  const meets = new Set(prefixes.map((p) => p.slice(6, 8)));
  assert.deepEqual([...meets].sort(), ["01", "02", "03", "04", "05", "06"]);
  assert.equal(prefixes.length, 30);
});
test("M2 5回開催の場（例：12月の中山）を見つけて、12レースを組み立てる", async () => {
  const f = fake((u) => {
    if (u.includes("/race/list/")) return res(`<a href="/race/sum/06/20990103/">中山</a>`);
    if (u.endsWith("race_id=209906050511")) return res(shutuba("15:25", "<p>1月3日（土）</p>"));
    if (/race_id=2099060505\d\d$/.test(u)) return res(shutuba("10:05"));
  });
  const t = liveTransport({ ...config(), live_fetch_enabled: true }, { fetch: f, sleep: async () => {} });
  const r = await t.getRoster(D);
  assert.equal(r.races.length, 12);
  assert.ok(r.races.every((x) => x.race_id.startsWith("2099060505")));
});
test("M3 名乗り：PC 版のページは user_agent、スマホ版のページは user_agent_sp。言語の指定も付ける", async () => {
  const f = fake(() => res("x")); const c = { ...config(), live_fetch_enabled: true };
  const t = liveTransport(c, { fetch: f, sleep: async () => {} });
  await t.getWinOddsRaw("209906010101");
  assert.equal(f.calls[0].opt.headers["User-Agent"], c.user_agent);
  assert.equal(f.calls[0].opt.headers["Accept-Language"], "ja,en-US;q=0.9");
  assert.match(c.user_agent_sp, /Android .* Mobile Safari/);
});
test("M4 決めた形以外の名乗り（空・崩れた Chrome・別ブラウザ・改行入り）では通信しない", async () => {
  for (const ua of ["", "curl/8.0", "Mozilla/5.0 (Windows NT 10.0) Chrome/124.0", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36\nX: y"]) {
    for (const key of ["user_agent", "user_agent_sp"]) {
      const f = fake(() => res("x")); const t = liveTransport({ ...config(), live_fetch_enabled: true, [key]: ua }, { fetch: f, sleep: async () => {} });
      await assert.rejects(t.getWinOddsRaw("209906010101"), (e) => e.code === "SOURCE_UNSET"); assert.equal(f.calls.length, 0, `${key}=${JSON.stringify(ua)}`);
    }
  }
});
test("M5 名乗りを変えても、拒否（403/429）で即停止・再試行なしは変わらない", async () => {
  for (const s of [403, 429]) {
    const f = fake(() => res("", s)); const t = liveTransport({ ...config(), live_fetch_enabled: true }, { fetch: f, sleep: async () => {} });
    await assert.rejects(t.getRoster(D), (e) => e.code === "ACCESS_DENIED" && e.status === s);
    await assert.rejects(t.getWinOddsRaw("209906010101"), (e) => e.code === "ACCESS_DENIED");
    assert.equal(f.calls.length, 1);
  }
});
test("M6 同梱の設定は実取得無効のまま（定時実行では通信しない）", async () => {
  const f = fake(() => res("x")); const t = liveTransport(config(), { fetch: f });
  await assert.rejects(t.getWinOddsRaw("209906010101"), (e) => e.code === "LIVE_DISABLED"); assert.equal(f.calls.length, 0);
});
