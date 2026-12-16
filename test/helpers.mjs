import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
export const CANARY_ODDS = "777.7";
export const CANARY_HORSE = "CANARYHORSE93";
export const CANARY_ERR = "CANARY_ERROR_SECRET";
export const tmp = () => mkdtempSync(join(tmpdir(), "vh-"));
export const config = () => JSON.parse(readFileSync(new URL("../adapter/config.json", import.meta.url), "utf8"));
export function simClock(startIso) {
  let t = Date.parse(startIso);
  return { now: () => t, sleepUntil: async (x) => { if (x > t) t = x; }, advance: (ms) => { t += ms; } };
}
// 合成データ：架空の日付（2099年）・架空のID
export function race(id, post, n = 3, canary = false) {
  return { race_id: id, post_time: post, surface: "芝", race_name: "合成R", horses: Array.from({ length: n }, (_, i) => ({ horse_number: i + 1, horse_id: canary && i === 0 ? CANARY_HORSE : `SYN${id}${i + 1}` })) };
}
export function oddsRaw(n, odds = "5.0") {
  const o = {}; for (let i = 1; i <= n; i++) o[String(i).padStart(2, "0")] = [i === 1 ? odds : "9.9", "", String(i)];
  return JSON.stringify({ status: "result", data: { odds: { "1": o } } });
}
export function simTransport({ clock, races, latencyMs = 1500, postTimes = {}, failFor = new Set(), oddsText = "5.0" }) {
  const calls = [];
  return {
    calls,
    getRoster: async () => ({ races }),
    getPostTime: async (id) => (typeof postTimes[id] === "function" ? postTimes[id]() : postTimes[id]) ?? races.find((r) => r.race_id === id).post_time,
    getWinOddsRaw: async (id) => {
      calls.push({ id, at: clock.now() }); clock.advance(latencyMs);
      if (failFor.has(id)) throw new Error(`${CANARY_ERR} ${CANARY_ODDS} ${CANARY_HORSE}`);
      return oddsRaw(races.find((r) => r.race_id === id).horses.length, oddsText);
    },
  };
}
export const readLedger = (dir) => { const p = join(dir, "ledger.jsonl"); return existsSync(p) ? readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []; };
