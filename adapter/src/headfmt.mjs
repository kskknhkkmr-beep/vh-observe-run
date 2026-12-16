// vh-head に載せてよいのは、この形式の seq・hash・run_id だけ。
export function validateHead(seq, hash, run) {
  if (!/^(0|[1-9]\d{0,9}|-1)$/.test(String(seq)) || !/^[0-9a-f]{64}$/.test(String(hash)) || !/^\d{1,20}-\d{1,3}$/.test(String(run))) return null;
  return { seq: Number(seq), hash: String(hash), run_id: String(run) };
}
