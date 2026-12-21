import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { canon, sha256 } from "./canon.mjs";
export const GENESIS = "0".repeat(64);
const hashOf = (r) => sha256(canon({ seq: r.seq, prev_hash: r.prev_hash, type: r.type, recorded_at: r.recorded_at, run_id: r.run_id, body: r.body }));

// 連鎖ハッシュ台帳の検証。上書き・穴・不整合を検出し、外部ヘッドがあれば末尾欠落も検出する。
export function verify(path, externalHead = null) {
  const lines = existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((l) => l.length) : [];
  let prev = GENESIS;
  for (let i = 0; i < lines.length; i++) {
    let r;
    try { r = JSON.parse(lines[i]); } catch { return { ok: false, reason: "parse", at: i }; }
    if (r.seq !== i) return { ok: false, reason: "seq_gap", at: i };
    if (r.prev_hash !== prev) return { ok: false, reason: "prev_mismatch", at: i };
    if (r.hash !== hashOf(r)) return { ok: false, reason: "hash_mismatch", at: i };
    prev = r.hash;
  }
  const head = { seq: lines.length - 1, hash: lines.length ? prev : GENESIS };
  if (externalHead) {
    if (externalHead.seq > head.seq) return { ok: false, reason: "tail_truncated", head };
    if (externalHead.seq >= 0) {
      const r = JSON.parse(lines[externalHead.seq]);
      if (r.hash !== externalHead.hash) return { ok: false, reason: "head_mismatch", head };
    }
  }
  return { ok: true, head };
}

export class Ledger {
  constructor(path, runId, clock, externalHead = null) {
    this.path = path; this.runId = runId; this.clock = clock;
    const v = verify(path, externalHead); // 外部ヘッドと合わなければ追記しない
    if (!v.ok) throw Object.assign(new Error("ledger_invalid"), { code: "LEDGER_INVALID" });
    this.seq = v.head.seq + 1; this.prev = v.head.hash;
  }
  append(type, body) {
    const r = { seq: this.seq, prev_hash: this.prev, type, recorded_at: new Date(this.clock.now()).toISOString(), run_id: this.runId, body };
    r.hash = hashOf(r);
    appendFileSync(this.path, canon(r) + "\n", { flag: "a" }); // 追記のみ。書き換えはしない
    this.seq++; this.prev = r.hash;
    return { seq: r.seq, hash: r.hash };
  }
  head() { return { seq: this.seq - 1, hash: this.prev }; }
}

