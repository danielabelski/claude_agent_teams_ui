// Probe-only sampler: CPU use, process spawn latency, top CPU consumers, and the app log copy.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const out = 'probe-logs';
fs.mkdirSync(out, { recursive: true });
let prev = os.cpus().map((c) => ({ ...c.times }));
const prevCpuTime = new Map();
const parse = (s) => { const m = /(\d+):(\d+):(\d+)/.exec(s); return m ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) : 0; };
function findLog(dir, depth) {
  if (depth < 0) return null;
  let es; try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  for (const e of es) {
    const p = path.join(dir, e.name);
    if (e.isFile() && e.name === 'app-errors.ndjson') return p;
    if (e.isDirectory() && (depth > 2 || /^TEST-|^user-data$|^logs$/.test(e.name))) { const r = findLog(p, depth - 1); if (r) return r; }
  }
  return null;
}
for (;;) {
  const cur = os.cpus().map((c) => ({ ...c.times }));
  let busy = 0, total = 0;
  cur.forEach((c, i) => { const d = (k) => c[k] - prev[i][k]; const t = d('user') + d('nice') + d('sys') + d('idle') + d('irq'); total += t; busy += t - d('idle'); });
  prev = cur;
  let t0 = performance.now();
  spawnSync('cmd.exe', ['/d', '/c', 'exit 0']);
  const spawnMs = Math.round(performance.now() - t0);
  t0 = performance.now();
  const tl = spawnSync('tasklist', ['/fo', 'csv', '/v', '/nh'], { encoding: 'utf8', maxBuffer: 1 << 26 });
  const tlMs = Math.round(performance.now() - t0);
  const top = [];
  for (const line of (tl.stdout || '').split('\n')) {
    const f = line.trim().replace(/^"|"$/g, '').split('","');
    if (f.length < 8) continue;
    const key = f[1], cpu = parse(f[7]);
    const d = cpu - (prevCpuTime.get(key) ?? cpu);
    prevCpuTime.set(key, cpu);
    if (d > 0) top.push([f[0], f[1], d]);
  }
  top.sort((a, b) => b[2] - a[2]);
  fs.appendFileSync(path.join(out, 'sample.ndjson'), JSON.stringify({ t: new Date().toISOString(), cpuPct: total ? Math.round(busy * 100 / total) : null, spawnMs, tlMs, freeMB: Math.round(os.freemem() / 1e6), top: top.slice(0, 6) }) + '\n');
  const log = findLog(os.tmpdir(), 5);
  if (log) try { fs.copyFileSync(log, path.join(out, 'app-errors.ndjson')); } catch {}
  await new Promise((r) => setTimeout(r, 4000));
}
