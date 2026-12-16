// 標本照合（JRA 公式との照合）の証跡。選定は決まった規則だけで行い、人が目で読んだ値を記録する。
// ここは取得をしない。照合結果の判定（成立の可否）は封印済みロジックの仕事で、ここではしない。
const RACE_ID = /^\d{12}$/;
// 規則：観測台帳の roster_snapshot に出たレースのうち、レース番号（race_id 末尾2桁）が rule.race_number のもの。
export function selectSamples(records, rule) {
  const rn = String(rule.race_number).padStart(2, "0");
  const ids = new Set();
  for (const r of records) if (r.type === "roster_snapshot") for (const race of r.body?.races ?? []) if (RACE_ID.test(race.race_id) && race.race_id.endsWith(rn)) ids.add(race.race_id);
  return [...ids].sort();
}
const KEYS = ["checked_at", "checked_by", "item", "jra_value", "race_id", "source_value"];
export function validateEvidence(e, rule, selected) {
  if (!e || typeof e !== "object" || Array.isArray(e)) return null;
  if (Object.keys(e).sort().join(",") !== KEYS.join(",")) return null;
  if (!RACE_ID.test(String(e.race_id)) || !selected.includes(e.race_id)) return null;
  if (!rule.items.includes(e.item) || !rule.checked_by.includes(e.checked_by)) return null;
  if (!Number.isInteger(e.jra_value) || e.jra_value < 0) return null;
  if (!(e.source_value === null || (Number.isInteger(e.source_value) && e.source_value >= 0))) return null;
  if (typeof e.checked_at !== "string" || Number.isNaN(Date.parse(e.checked_at)) || !/Z$|[+-]\d\d:\d\d$/.test(e.checked_at)) return null;
  return { ...e, match: e.source_value === null ? null : e.source_value === e.jra_value };
}
