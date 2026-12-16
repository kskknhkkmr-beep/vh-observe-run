import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
const walk = (d) => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const files = [...walk("adapter"), ".github/workflows/vh-observe.yml"].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
const h = (b) => createHash("sha256").update(b).digest("hex");
const body = files.map((f) => `${h(readFileSync(f))}  ${f}\n`).join("");
process.stdout.write(`${h(body)}  files=${files.length}\n`);
