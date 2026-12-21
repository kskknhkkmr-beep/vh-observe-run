// 実取得の経路（v0.4.0）。設定 live_fetch_enabled が false の間は一切通信しない。
// 有効化しても、取得先 URL（config.source）と解析器（sources.mjs）が揃うまでは通信しない。
// 通信は1本ずつ、最小間隔を空け、タイムアウトで打ち切り、再試行しない。
// 名乗り：config.user_agent をそのまま送る（スマホ版のページだけ config.user_agent_sp）。v0.4.3 からは Chrome の形式も可（オーナー決定）。
// 拒否（HTTP 401/403/429）を一度でも受けたら、以後この実行では一切通信しない（ACCESS_DENIED）。迂回・再試行はしない。
// v0.4.2：拒否の番号（401/403/429 のどれか）だけを status として持たせる。応答本文は読まない。
import { parsers } from "./sources.mjs";
const fail = (code, status) => Object.assign(new Error(code), status === undefined ? { code } : { code, status });
const refuseAll = (code) => { const r = async () => { throw fail(code); }; return { getRoster: r, getPostTime: r, getWinOddsRaw: r, live: false }; };
const RACE_ID = /^\d{12}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DENY = new Set([401, 403, 429]);
// v0.4.3（オーナー決定 2026-12-19）：名乗りは、観測用の形式か、Chrome の形式のどちらかだけを通す。それ以外の文字列は通信せずに止める。
const UA = /^(vh-observe\/\d+\.\d+\.\d+ \(\+https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\)|Mozilla\/5\.0 \((Windows NT 10\.0; Win64; x64|Linux; Android \d+; [A-Za-z0-9 ]+)\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/\d+\.0\.0\.0 (Mobile )?Safari\/537\.36)$/;
export function fillUrl(tpl, { race_id, date }) {
  if (typeof tpl !== "string" || !/^https:\/\/[^\s]+$/.test(tpl)) throw fail("SOURCE_UNSET");
  if (race_id !== undefined && !RACE_ID.test(String(race_id))) throw fail("BAD_INPUT");
  if (date !== undefined && !DATE.test(String(date))) throw fail("BAD_INPUT");
  return tpl.replace("{race_id}", race_id ?? "").replace("{yyyymmdd}", date ? date.replaceAll("-", "") : "");
}
// 応答の文字コードを判定して文字列にする（netkeiba DB は EUC-JP、スマホ版と API は UTF-8）。
export function decodeBody(buf, contentType = "") {
  const head = new TextDecoder("latin1").decode(buf.slice(0, 2048)).toLowerCase();
  const ct = String(contentType).toLowerCase();
  const euc = /charset=["']?euc-jp/.test(ct) || /charset=["']?euc-jp/.test(head);
  return new TextDecoder(euc ? "euc-jp" : "utf-8").decode(buf);
}
export function liveTransport(config, deps = {}) {
  if (config.live_fetch_enabled !== true) return refuseAll("LIVE_DISABLED");
  const src = config.source ?? {};
  const ps = deps.parsers ?? parsers;
  if (!src.win_odds_url || !src.roster_url || !src.post_time_url || typeof ps.roster !== "function" || typeof ps.postTime !== "function") return refuseAll("SOURCE_UNSET");
  if (typeof config.user_agent !== "string" || !UA.test(config.user_agent)) return refuseAll("SOURCE_UNSET");
  const uaSp = config.user_agent_sp ?? config.user_agent;
  if (typeof uaSp !== "string" || !UA.test(uaSp)) return refuseAll("SOURCE_UNSET");
  const uaFor = (url) => (/^https:\/\/[a-z.]*\.sp\.netkeiba\.com\//.test(url) ? uaSp : config.user_agent);
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const gap = Math.max(1000, Number(config.min_request_interval_ms) || 1000);
  const timeoutMs = Math.max(1, Number(config.fetch_timeout_sec) || 10) * 1000;
  let last = -Infinity;
  let denied = false;
  let deniedStatus;
  let rosterDate = null;
  const get = async (url) => {
    if (denied) throw fail("ACCESS_DENIED", deniedStatus);
    const wait = last + gap - now(); if (wait > 0) await sleep(wait);
    last = now();
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), timeoutMs);
    let res;
    try { res = await fetchFn(url, { signal: ac.signal, redirect: "error", headers: { "User-Agent": uaFor(url), "Accept-Language": "ja,en-US;q=0.9" } }); }
    catch { clearTimeout(t); throw fail("FETCH_FAILED"); }
    try {
      if (res && DENY.has(res.status)) { denied = true; deniedStatus = res.status; throw fail("ACCESS_DENIED", deniedStatus); }
      if (!res || !res.ok) throw fail("FETCH_FAILED");
      const buf = new Uint8Array(await res.arrayBuffer());
      return decodeBody(buf, res.headers?.get?.("content-type") ?? "");
    } catch (e) { if (e?.code === "ACCESS_DENIED") throw e; throw fail("FETCH_FAILED"); }
    finally { clearTimeout(t); }
  };
  const getKind = (kind, p) => get(fillUrl(kind === "list" ? src.roster_url : src.post_time_url, p));
  return {
    live: true,
    getRoster: async (date) => { if (!DATE.test(String(date))) throw fail("BAD_INPUT"); rosterDate = date; return ps.roster(getKind, date); },
    getPostTime: async (race_id) => { if (!rosterDate) throw fail("BAD_INPUT"); return ps.postTime(getKind, race_id, rosterDate); },
    getWinOddsRaw: async (race_id) => get(fillUrl(src.win_odds_url, { race_id })),
  };
}

