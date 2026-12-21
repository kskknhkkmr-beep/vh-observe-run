import { canon, sha256 } from "./canon.mjs";
// 単勝オッズ応答（{data:{odds:{"1":{"01":["2.9","","2"]}}}}）を馬番ごとの配列にする。判定はしない。
export function parseWinOdds(rawText) {
  let json;
  try { json = JSON.parse(rawText); } catch { return { horses: [], parse_ok: false }; }
  const win = json && typeof json.data === "object" && json.data?.odds?.["1"];
  if (!win || typeof win !== "object") return { horses: [], parse_ok: false };
  const horses = Object.entries(win).map(([padded, v]) => ({
    horse_number: parseInt(padded, 10),
    odds_text: Array.isArray(v) ? String(v[0] ?? "") : "",
  })).filter((h) => Number.isInteger(h.horse_number)).sort((a, b) => a.horse_number - b.horse_number);
  return { horses, parse_ok: true };
}
export function snapshotBody({ race, version, startedAt, receivedAt, rawText }) {
  const { horses, parse_ok } = parseWinOdds(rawText);
  const byNum = new Map(race.horses.map((h) => [h.horse_number, h.horse_id]));
  const rows = horses.map((h) => ({ ...h, horse_id: byNum.get(h.horse_number) ?? null }));
  const body = {
    race_id: race.race_id, schedule_version: version.version, post_time: version.post_time,
    fetch_started_at: new Date(startedAt).toISOString(), received_at: new Date(receivedAt).toISOString(),
    roster_field_size: race.horses.length, odds_count: rows.length, parse_ok,
    raw_sha256: sha256(rawText), horses: rows,
  };
  body.input_fingerprint = sha256(canon({ race_id: body.race_id, post_time: body.post_time, horses: rows }));
  return body;
}

