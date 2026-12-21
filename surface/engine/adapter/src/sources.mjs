// netkeiba 用の解析器（v0.4.0）。既存 VH の lib/scraper.ts で実際に使われていた読み方を移植した。
// ここは HTML を読むだけで、通信は transport.mjs の get() だけが行う（間隔・名乗り・拒否時の停止はそちらで守る）。
// 判定（窓内の版の選択・除外）はしない。

const RACE_ID = /^\d{12}$/;

// レース一覧ページ（db.netkeiba.com/race/list/YYYYMMDD/）から、12桁の race_id と会場コードを拾う。
export function parseRaceList(html) {
  const ids = new Set();
  for (const m of String(html).matchAll(/\/race\/(\d{12})\//g)) ids.add(m[1]);
  const venues = new Set();
  for (const m of String(html).matchAll(/\/race\/(?:sum|pay)\/(\d{2})\/\d{8}\//g)) venues.add(m[1]);
  return { ids: [...ids].sort(), venues: [...venues].sort() };
}

const toPlain = (s) => String(s).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
  .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));

// 出馬表（スマホ版 shutuba）から、発走時刻と「馬番・馬ID」だけを読む。馬名・騎手・オッズは読まない。
// 馬番は並び順ではなく、行の <td class="Waku{枠}">{馬番}</td> から読む（既存 VH の再発防止策を踏襲）。
export function parseShutuba(html, race_id, date) {
  if (!RACE_ID.test(String(race_id)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) return null;
  const plain = toPlain(html);
  const tm = plain.match(/(\d{2}):(\d{2})\s*発走/) ?? plain.match(/(\d{2}):(\d{2})\s*[芝ダ障]/);
  const post_time = tm && Number(tm[1]) < 24 && Number(tm[2]) < 60 ? `${date}T${tm[1]}:${tm[2]}:00+09:00` : null;
  const horses = [];
  for (const chunk of String(html).split(/<tr class="HorseList"/).slice(1)) {
    const w = chunk.match(/<td class="Waku\d+"[^>]*>\s*(\d{1,2})\s*<\/td>/);
    if (!w) continue;
    const horse_number = parseInt(w[1], 10);
    if (!(horse_number >= 1 && horse_number <= 18)) continue;
    const idm = chunk.match(/id="db_(\d+)"/) ?? chunk.match(/horse_id=(\d+)/);
    if (!idm) continue;
    horses.push({ horse_number, horse_id: idm[1] });
  }
  const nums = horses.map((h) => h.horse_number);
  const dup = new Set(nums).size !== nums.length; // 馬番の重複は解析異常として、馬の一覧を出さない
  horses.sort((a, b) => a.horse_number - b.horse_number);
  return { race_id: String(race_id), post_time, horses: dup ? [] : horses, entries_pending: dup || horses.length === 0 };
}

// 一覧に race_id が無い日（未来の開催日）は、会場ごとに 11R の出馬表を探して開催回・日を特定する（既存 VH の方式）。
// 土曜は奇数日目、日曜は偶数日目。見つかった時点でその会場の探索をやめる。
// v0.4.3：開催回は 1〜6 回まで探す（v0.4.2 までは 1〜4 回で、5回開催の場が取れなかった）。
export function probeCandidates(date, venue) {
  const [y, m, d] = date.split("-").map(Number);
  const sat = new Date(Date.UTC(y, m - 1, d)).getUTCDay() === 6;
  const days = sat ? [1, 3, 5, 7, 9] : [2, 4, 6, 8, 10];
  const out = [];
  for (let meet = 1; meet <= 6; meet++) for (const dd of days) out.push(`${y}${venue}${String(meet).padStart(2, "0")}${String(dd).padStart(2, "0")}`);
  return { prefixes: out, dateText: `${m}月${d}日` };
}

// 1日分の出走表を組み立てる。get(kind, params) は transport が渡す（kind: "list" | "shutuba"）。
// 拒否（ACCESS_DENIED）はそのまま上へ投げる。存在しないページ（FETCH_FAILED）は探索中だけ読み飛ばす。
export async function buildRoster(get, date) {
  const { ids, venues } = parseRaceList(await get("list", { date }));
  let raceIds = ids;
  if (raceIds.length === 0) {
    raceIds = [];
    for (const v of venues) {
      const { prefixes, dateText } = probeCandidates(date, v);
      for (const p of prefixes) {
        let html;
        try { html = await get("shutuba", { race_id: `${p}11` }); }
        catch (e) { if (e?.code === "ACCESS_DENIED") throw e; continue; }
        if (String(html).includes(dateText)) { for (let r = 1; r <= 12; r++) raceIds.push(`${p}${String(r).padStart(2, "0")}`); break; }
      }
    }
  }
  const races = [];
  for (const id of raceIds) {
    let html;
    try { html = await get("shutuba", { race_id: id }); }
    catch (e) { if (e?.code === "ACCESS_DENIED") throw e; continue; }
    const r = parseShutuba(html, id, date);
    if (r && r.post_time && !r.entries_pending) races.push({ race_id: r.race_id, post_time: r.post_time, horses: r.horses });
  }
  return { races };
}

// 発走時刻の再確認（出馬表を1枚だけ読む）。読めなければ null。
export async function readPostTime(get, race_id, date) {
  const r = parseShutuba(await get("shutuba", { race_id }), race_id, date);
  return r?.post_time ?? null;
}

export const parsers = { roster: buildRoster, postTime: readPostTime };

