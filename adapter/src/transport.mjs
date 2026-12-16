// 実取得の経路（v0.3.0）。設定 live_fetch_enabled が false の間は一切通信しない。
// 有効化しても、取得先 URL（config.source）と出走表・発走時刻の解析器（sources.mjs）が揃うまでは通信しない。
// 通信は1本ずつ、最小間隔を空け、タイムアウトで打ち切り、再試行しない。
import { parsers } from "./sources.mjs";
const fail = (code) => Object.assign(new Error(code), { code });
const refuseAll = (code) => { const r = async () => { throw fail(code); }; return { getRoster: r, getPostTime: r, getWinOddsRaw: r, live: false }; };
const RACE_ID = /^\d{12}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export function fillUrl(tpl, { race_id, date }) {
  if (typeof tpl !== "string" || !/^https:\/\/[^\s]+$/.test(tpl)) throw fail("SOURCE_UNSET");
  if (race_id !== undefined && !RACE_ID.test(String(race_id))) throw fail("BAD_INPUT");
  if (date !== undefined && !DATE.test(String(date))) throw fail("BAD_INPUT");
  return tpl.replace("{race_id}", race_id ?? "").replace("{yyyymmdd}", date ? date.replaceAll("-", "") : "");
}
export function liveTransport(config, deps = {}) {
  if (config.live_fetch_enabled !== true) return refuseAll("LIVE_DISABLED");
  const src = config.source ?? {};
  const ps = deps.parsers ?? parsers;
  if (!src.win_odds_url || !src.roster_url || !src.post_time_url || typeof ps.roster !== "function" || typeof ps.postTime !== "function") return refuseAll("SOURCE_UNSET");
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const gap = Math.max(1000, Number(config.min_request_interval_ms) || 1000);
  const timeoutMs = Math.max(1, Number(config.fetch_timeout_sec) || 10) * 1000;
  let last = -Infinity;
  const get = async (url) => {
    const wait = last + gap - now(); if (wait > 0) await sleep(wait);
    last = now();
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetchFn(url, { signal: ac.signal, redirect: "error" });
      if (!res || !res.ok) throw fail("FETCH_FAILED");
      return await res.text();
    } catch { throw fail("FETCH_FAILED"); } finally { clearTimeout(t); }
  };
  return {
    live: true,
    getRoster: async (date) => ps.roster(await get(fillUrl(src.roster_url, { date })), date),
    getPostTime: async (race_id) => ps.postTime(await get(fillUrl(src.post_time_url, { race_id })), race_id),
    getWinOddsRaw: async (race_id) => get(fillUrl(src.win_odds_url, { race_id })),
  };
}
