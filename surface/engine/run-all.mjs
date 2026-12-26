import { writeFileSync, appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { event } from "./adapter/src/log.mjs";
import { Ledger } from "./adapter/src/ledger.mjs";
import { snapshotBody } from "./adapter/src/parse.mjs";

// 全レース用（2026-12-26）。封印した adapter/src/run.mjs は変えず、その写しに、全レースに要る所だけを足した物（同時刻のレース、読めなかったレースの明示、途中から続ける）。
// 元の版は、同じ時刻のレースが2つあると、1つ目を取っている間に2つ目の予定を過ぎたとみなして捨てていた。
// 枠の間隔は15秒なので、12秒までの遅れなら同じ枠のうち。発走5分前（取ってよい時間の終わり）は決して越えない。
export const LATE_MS = 12000;
const tooLate = (job, now) => now > job.at + LATE_MS || now >= Date.parse(job.version.post_time) - 300000;

const hm = (iso, tz = 9) => { const d = new Date(Date.parse(iso) + tz * 3600e3); return d.toISOString().slice(11, 16); };

// 1回の観測ジョブ（1セグメント）。判定（窓内の版の選択・除外）は封印済みロジックの仕事で、ここではしない。
export async function runSegment({ config, segmentId, date, transport, clock, outDir, runId, externalHead = null, maxRaces = Infinity, sendLimit = { until: null }, mode = {}, onHead = null }) {
  const seg = config.segments.find((s) => s.id === segmentId);
  const counts = { segment: segmentId, races: 0, versions: 0, snapshots: 0, empty: 0, failed: 0 };
  event("VH_RUN_START", { segment: segmentId });
  let ledger;
  try { ledger = new Ledger(join(outDir, "ledger.jsonl"), runId, clock, externalHead); }
  catch { event("VH_LEDGER_INVALID", { exit: 3 }); return 3; }

  // 途中で止まった回の続き：この回の記録が既にあれば、一覧も取った枠もそのまま使い、残りだけを取る
  const mine = existsSync(join(outDir, "ledger.jsonl")) ? readFileSync(join(outDir, "ledger.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.run_id === runId) : [];
  const old = mine.find((r) => r.type === "roster_snapshot");
  if (old) mode.skipRoster = true;

  let roster;
  try { roster = await transport.getRoster(date); }
  catch (e) {
    if (e?.code === "LIVE_DISABLED") { event("VH_LIVE_DISABLED", { exit: 0 }); return 0; }
    if (e?.code === "SOURCE_UNSET") { event("VH_SOURCE_UNSET", { exit: 0 }); return 0; }
    if (e?.code === "ACCESS_DENIED") return denied(ledger, outDir, "roster", null, e.status);
    ledger.append("roster_failed", { date, error: "ROSTER_FETCH_FAILED" });
    event("VH_FETCH_FAILED", { failed: 1, exit: 4 }); writeHead(outDir, ledger); return 4;
  }
  const W0 = config.window_start_sec_before_post * 1000;
  const inSeg = (postIso) => { const w = hm(new Date(Date.parse(postIso) - W0).toISOString()); return w >= seg.window_start_from && w < seg.window_start_until; };
  const races = old ? old.body.races : roster.races.filter((r) => inSeg(r.post_time))
    .sort((a, b) => Date.parse(a.post_time) - Date.parse(b.post_time) || a.race_id.localeCompare(b.race_id))
    // 試運転（maxRaces 指定時）は、窓がまだ始まっていないレースから先頭の maxRaces 件だけ
    .filter((r) => maxRaces === Infinity || Date.parse(r.post_time) - W0 > clock.now())
    .slice(0, maxRaces);
  const capturedAt = clock.now();
  if (old) ledger.append("resumed", { date, segment: segmentId, resumed_at: new Date(capturedAt).toISOString() });
  else ledger.append("roster_snapshot", {
    unread: roster.unread ?? [],
    date, segment: segmentId, captured_at: new Date(capturedAt).toISOString(),
    races: races.map((r) => ({ ...r, captured_before_window: capturedAt < Date.parse(r.post_time) - W0 })),
  });
  counts.races = races.length;

  const state = new Map();
  const addVersion = (race, postIso) => {
    const st = state.get(race.race_id) ?? { race, versions: [] };
    const version = { version: st.versions.length + 1, post_time: postIso, observed_at: new Date(clock.now()).toISOString() };
    st.versions.push(version); state.set(race.race_id, st);
    ledger.append("schedule_version", { race_id: race.race_id, ...version });
    counts.versions++;
    return version;
  };
  const queue = [];
  const plan = (race, version) => {
    const T = Date.parse(version.post_time);
    queue.push({ at: T - config.schedule_recheck_lead_sec * 1000, kind: "recheck", race, version });
    for (const off of config.poll_offsets_sec) queue.push({ at: T - off * 1000, kind: "poll", race, version });
  };
  const taken = new Set();
  for (const r of mine) {
    if (r.type === "schedule_version") { const race = races.find((x) => x.race_id === r.body.race_id), st = state.get(race.race_id) ?? { race, versions: [] }; st.versions.push({ version: r.body.version, post_time: r.body.post_time, observed_at: r.body.observed_at }); state.set(race.race_id, st); }
    if (r.type === "odds_snapshot" || r.type === "fetch_failed") { const v = state.get(r.body.race_id).versions[r.body.schedule_version - 1], t = Date.parse(r.body.fetch_started_at); for (const off of config.poll_offsets_sec) { const at = Date.parse(v.post_time) - off * 1000; if (t >= at - 1000 && t < at + 14000) taken.add(`${r.body.race_id}#${v.version}#${at}`); } }
  }
  for (const r of races) plan(r, state.get(r.race_id)?.versions.at(-1) ?? addVersion(r, r.post_time));
  for (const j of queue) {
    if (j.kind === "poll" && taken.has(`${j.race.race_id}#${j.version.version}#${j.at}`)) j.at = -Infinity;      // もう取った枠
    // 発走時刻の見直しを止まっている間に逃したら、最初の枠より前なら今すぐ見直す
    if (old && j.kind === "recheck" && j.at < clock.now() && clock.now() < Date.parse(j.version.post_time) - W0 - 5000) j.at = clock.now();
  }

  while (queue.length) {
    queue.sort((a, b) => a.at - b.at || a.race.race_id.localeCompare(b.race.race_id));
    const job = queue.shift();
    const cur = state.get(job.race.race_id).versions.at(-1);
    if (job.version !== cur) continue;            // 旧版の予定は捨てる
    if (tooLate(job, clock.now())) continue;      // 順番待ちの短い遅れだけ許す。過ぎた予定は取りに行かない（後付け禁止）
    await clock.sleepUntil(job.at);
    if (tooLate(job, clock.now())) continue;      // 起きるのが遅れた時も、過ぎた枠は取りに行かない
    if (job.kind === "recheck") {
      let latest;
      try { latest = await transport.getPostTime(job.race.race_id); }
      catch (e) { if (e?.code === "ACCESS_DENIED") return denied(ledger, outDir, "post_time", job.race.race_id, e.status); latest = null; }
      if (latest && latest !== cur.post_time) plan(job.race, addVersion(job.race, latest));
      continue;
    }
    const startedAt = clock.now();
    try {
      sendLimit.until = Date.parse(cur.post_time) - 300000;   // 通信を出す直前に、live-bridge がこの時刻を見る
      const raw = await transport.getWinOddsRaw(job.race.race_id);
      const body = snapshotBody({ race: job.race, version: cur, startedAt, receivedAt: clock.now(), rawText: raw });
      ledger.append("odds_snapshot", body);
      if (body.odds_count === 0) counts.empty++; else counts.snapshots++;
    } catch (e) {
      if (e?.code === "ACCESS_DENIED") return denied(ledger, outDir, "odds", job.race.race_id, e.status);
      ledger.append("fetch_failed", { race_id: job.race.race_id, schedule_version: cur.version, fetch_started_at: new Date(startedAt).toISOString(), error: "ODDS_FETCH_FAILED" });
      counts.failed++;
    }
    // このレースの最後の枠が済んだ。ここまでの先端を、発走前の証拠として送る係へ渡す（待たない・失敗しても取得は続ける）
    if (onHead && job.at === Date.parse(cur.post_time) - Math.min(...config.poll_offsets_sec) * 1000) try { onHead({ ...ledger.head(), run_id: runId }); } catch {}
  }
  writeHead(outDir, ledger);
  event("VH_RUN_END", counts);
  return 0;
}
// 取得元に拒否されたら、その場で観測をやめる（再試行・迂回なし）。拒否の事実だけを台帳に残す。
// v0.4.2：拒否の番号（401/403/429）も残す。それ以外の値は null にする。
const DENY_STATUS = new Set([401, 403, 429]);
function denied(ledger, outDir, stage, race_id, status) {
  const http_status = DENY_STATUS.has(status) ? status : null;
  ledger.append("access_denied", { stage, race_id, error: "ACCESS_DENIED", http_status });
  event("VH_ACCESS_DENIED", http_status === null ? { exit: 5 } : { status: http_status, exit: 5 }); writeHead(outDir, ledger); return 5;
}
// 最新ヘッド。リポジトリ外保持の対象（保持の仕組みは権限付与のGO後）。
function writeHead(outDir, ledger) {
  const h = { ...ledger.head(), run_id: ledger.runId };
  writeFileSync(join(outDir, "head.json"), JSON.stringify(h));
  // 次のジョブ（vh-head）へ渡す。渡すのは seq・hash・run_id だけで、形式は head.mjs 側でも検証する。
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `head_seq=${h.seq}\nhead_hash=${h.hash}\nhead_run=${h.run_id}\n`);
}

