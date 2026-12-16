import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { event, setSink } from "../adapter/src/log.mjs";
import { runSegment } from "../adapter/src/run.mjs";
import { tmp, config, simClock, race, simTransport, CANARY_ODDS, CANARY_HORSE, CANARY_ERR } from "./helpers.mjs";
const LINE = /^VH_[A-Z_]+( [a-z_]+=\d+)*$/;
const noCanary = (s) => { for (const c of [CANARY_ODDS, CANARY_HORSE, CANARY_ERR, "209901"]) assert.ok(!s.includes(c), `leak: ${c}`); };

test("L1 合成の観測1周で、ログに取得データ（カナリア）が出ない", async () => {
  const lines = []; setSink((l) => lines.push(l));
  const clock = simClock("2099-01-03T09:00:00+09:00");
  const races = [race("209901010101", "2099-01-03T10:05:00+09:00", 3, true), race("209901010102", "2099-01-03T10:35:00+09:00", 4)];
  const tr = simTransport({ clock, races, oddsText: CANARY_ODDS, failFor: new Set(["209901010102"]) });
  const dir = tmp();
  assert.equal(await runSegment({ config: config(), segmentId: 1, date: "2099-01-03", transport: tr, clock, outDir: dir, runId: "t" }), 0);
  const out = lines.join("\n"); noCanary(out);
  for (const l of lines) assert.match(l, LINE);
  assert.ok(readFileSync(join(dir, "ledger.jsonl"), "utf8").includes(CANARY_ODDS), "データは台帳には残る");
  setSink((l) => process.stdout.write(l + "\n"));
});
test("L2 event は未許可コード・未許可キー・非整数値を落とす", () => {
  const lines = []; setSink((l) => lines.push(l));
  event("VH_RUN_END", { snapshots: 2, odds: 777.7, races: "777.7", horse: CANARY_HORSE, empty: 1.5 });
  event("LEAK " + CANARY_ODDS, {});
  assert.deepEqual(lines, ["VH_RUN_END snapshots=2", "VH_FATAL"]);
  setSink((l) => process.stdout.write(l + "\n"));
});
test("L3 ガード下では console と未捕捉例外がデータを出さない", () => {
  const d = tmp(); const f = join(d, "g.mjs");
  writeFileSync(f, `import { installGuard } from ${JSON.stringify(new URL("../adapter/src/log.mjs", import.meta.url).href)};
installGuard(); console.log("${CANARY_ODDS}"); console.error("${CANARY_HORSE}"); process.emitWarning("${CANARY_ERR}");
setTimeout(() => { throw new Error("${CANARY_ERR} ${CANARY_ODDS}"); }, 10);`);
  const r = spawnSync(process.execPath, [f], { encoding: "utf8" });
  const all = r.stdout + r.stderr; noCanary(all);
  assert.equal(r.status, 70); assert.equal(all.trim(), "VH_FATAL exit=70");
});
test("L4 本番エントリは実取得無効のまま、通信せず台帳も書かずに終わる", () => {
  const d = tmp();
  const r = spawnSync(process.execPath, ["--no-warnings", new URL("../adapter/bin/observe.mjs", import.meta.url).pathname], { encoding: "utf8", env: { ...process.env, VH_SEGMENT: "1", VH_OUT_DIR: d } });
  assert.equal(r.status, 0); assert.equal((r.stdout + r.stderr).trim(), "VH_RUN_START segment=1\nVH_LIVE_DISABLED exit=0");
  assert.ok(!existsSync(join(d, "ledger.jsonl")) || readFileSync(join(d, "ledger.jsonl"), "utf8") === "");
});
test("L5 ワークフローにデータを外へ出す経路がなく、書き込みは head ジョブだけ", () => {
  const y = readFileSync(new URL("../.github/workflows/vh-observe.yml", import.meta.url), "utf8").replace(/#.*$/gm, "");
  for (const bad of [/upload-artifact/, /actions\/cache/, /set -x/, /\becho\b/, /\bcat\b/, /\btee\b/, /ACTIONS_STEP_DEBUG/, /ACTIONS_RUNNER_DEBUG/, /\bpull_request/, /workflow_run/, /::(debug|notice|warning|error|group)/, /GITHUB_STEP_SUMMARY/, /\bnpm\b/, /force/])
    assert.ok(!bad.test(y), `forbidden: ${bad}`);
  const obs = y.slice(y.indexOf("\n  observe:"), y.indexOf("\n  head:")); const head = y.slice(y.indexOf("\n  head:"), y.indexOf("\n  verdict:"));
  assert.match(y.slice(0, y.indexOf("\njobs:")), /permissions:\s*\n\s*contents: read/);
  assert.ok(!/write/.test(obs), "observe は読み取りのみ"); assert.match(obs, /contents: read/);
  assert.equal((y.match(/:\s*write\b/g) || []).length, 1); assert.match(head, /permissions:\s*\n\s*contents: write/);
  assert.match(head, /needs: observe/);
  assert.match(obs, /if: vars\.VH_OBSERVE_ENABLED == 'true'/); assert.match(head, /if: \$\{\{ !cancelled\(\) && vars\.VH_OBSERVE_ENABLED == 'true'/);
  assert.equal((obs.match(/persist-credentials: false/g) || []).length, 2, "observe は資格情報を残さない");
  const runs = [...y.matchAll(/^\s*run:\s*(.+)$/gm)].map((m) => m[1].trim());
  assert.deepEqual(runs, ["node --no-warnings adapter/bin/observe.mjs", "node --no-warnings adapter/bin/store.mjs", "node --no-warnings adapter/bin/head.mjs", "exit 1"]); // v0.3.0: store を追加 / v0.4.1: verdict（観測失敗の表示）を追加
});
test("L6 設定は実取得無効・窓は6〜5分前・取得は5分前までに終わる", () => {
  const c = config();
  assert.equal(c.live_fetch_enabled, false);
  assert.equal(c.window_start_sec_before_post, 360); assert.equal(c.window_end_sec_before_post, 300);
  for (const o of c.poll_offsets_sec) { assert.ok(o <= 360 && o > 300); assert.ok(o - c.fetch_timeout_sec >= 300); }
});
test("L7 秘密情報は store ステップの鍵1つだけで、observe の GITHUB_TOKEN は読み取りのまま", () => {
  const y = readFileSync(new URL("../.github/workflows/vh-observe.yml", import.meta.url), "utf8").replace(/#.*$/gm, "");
  assert.deepEqual([...y.matchAll(/secrets\.([A-Z_]+)/g)].map((m) => m[1]), ["VH_STORE_DEPLOY_KEY"]);
  const obs = y.slice(y.indexOf("\n  observe:"), y.indexOf("\n  head:"));
  const store = obs.slice(obs.indexOf("- name: store"));
  assert.match(store, /VH_STORE_KEY: \$\{\{ secrets\.VH_STORE_DEPLOY_KEY \}\}/); assert.match(store, /VH_STORE_REPO: \$\{\{ vars\.VH_STORE_REPO \}\}/);
  assert.ok(obs.indexOf("- name: observe") < obs.indexOf("- name: store"), "store は observe の後");
  assert.ok(!/write/.test(obs));
});

test("L8 （v0.4.1）失敗・拒否の回も台帳を保存し、最後に失敗として示す。手動実行は segment と trial だけを受け取る", () => {
  const y = readFileSync(new URL("../.github/workflows/vh-observe.yml", import.meta.url), "utf8").replace(/#.*$/gm, "");
  const obs = y.slice(y.indexOf("\n  observe:"), y.indexOf("\n  head:")); const verdict = y.slice(y.indexOf("\n  verdict:"));
  assert.match(obs.slice(obs.indexOf("- name: observe")), /continue-on-error: true/);
  assert.match(obs.slice(obs.indexOf("- name: store")), /if: \$\{\{ !cancelled\(\) \}\}/);
  assert.match(obs, /obs_outcome: \$\{\{ steps\.obs\.outcome \}\}/);
  assert.match(verdict, /needs\.observe\.outputs\.obs_outcome == 'failure'/); assert.match(verdict, /permissions: \{\}/);
  const on = y.slice(0, y.indexOf("\npermissions:"));
  assert.match(on, /workflow_dispatch:/); assert.deepEqual([...on.matchAll(/^ {6}([a-z_]+):\s*$/gm)].map((m) => m[1]), ["segment", "trial"]);
  assert.match(obs, /VH_TRIAL: \$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.trial && '1' \|\| '0' \}\}/);
});
test("L9 （v0.4.1）試運転の上書きは「手動実行 かつ trial=1」のときだけ。定時実行で VH_TRIAL=1 でも実取得しない", () => {
  const src = readFileSync(new URL("../adapter/bin/observe.mjs", import.meta.url), "utf8");
  assert.match(src, /const trial = process\.env\.GITHUB_EVENT_NAME === "workflow_dispatch" && process\.env\.VH_TRIAL === "1";/);
  assert.equal((src.match(/live_fetch_enabled = true/g) || []).length, 1);
  const d = tmp();
  const r = spawnSync(process.execPath, ["--no-warnings", new URL("../adapter/bin/observe.mjs", import.meta.url).pathname], { encoding: "utf8", env: { ...process.env, VH_SEGMENT: "1", VH_OUT_DIR: d, VH_TRIAL: "1", GITHUB_EVENT_NAME: "schedule" } });
  assert.equal(r.status, 0); assert.equal((r.stdout + r.stderr).trim(), "VH_RUN_START segment=1\nVH_LIVE_DISABLED exit=0");
});
