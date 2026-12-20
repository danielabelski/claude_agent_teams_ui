// PROBE ONLY (ci/win-probe-r2): CPU profile summary of the Host process.
import { Session } from 'node:inspector';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { syncBuiltinESMExports } from 'node:module';

const marker = 'C:\\probe-prof-enable';
if (process.platform === 'win32' && existsSync(marker)) {
  const out = readFileSync(marker, 'utf8').trim();
  const log = (value: unknown): void => {
    try { appendFileSync(out, JSON.stringify(value) + '\n'); } catch { /* probe only */ }
  };
  const fsm = createRequire(import.meta.url)('node:fs') as Record<string, any>;
  const counters: Record<string, number> = {};
  (globalThis as any).__probeCount = (k: string): void => { counters[k] = (counters[k] ?? 0) + 1; };
  const stacks = new Map<string, number>();
  const stats = new Map<string, { n: number; ms: number }>();
  const wrap = (obj: Record<string, any>, name: string, label: string): void => {
    const orig = obj[name];
    obj[name] = function (this: unknown, ...args: unknown[]) {
      const t = performance.now();
      if (label === 'realpath.native' && String(args[0]).endsWith('host\\store')) {
        const old = Error.stackTraceLimit; Error.stackTraceLimit = 14;
        const st = (new Error().stack ?? '').split('\n').slice(2).map((l) => l.trim().replace(/^at /, '').replace(/\(.*[\\/]dist[\\/]/, '(').replace(/\)$/, ''));
        Error.stackTraceLimit = old;
        const k = st.join(' < ');
        stacks.set(k, (stacks.get(k) ?? 0) + 1);
      }
      try { return orig.apply(this, args); } finally {
        const key = label + ' ' + String(args[0]);
        const row = stats.get(key) ?? { n: 0, ms: 0 };
        row.n++; row.ms += performance.now() - t; stats.set(key, row);
      }
    };
    Object.assign(obj[name], orig);
  };
  wrap(fsm, 'lstatSync', 'lstat');
  wrap(fsm, 'statSync', 'stat');
  wrap(fsm, 'realpathSync', 'realpath');
  wrap(fsm.realpathSync, 'native', 'realpath.native');
  syncBuiltinESMExports();
  setInterval(() => {
    let n = 0, ms = 0;
    for (const r of stats.values()) { n += r.n; ms += r.ms; }
    const top = [...stats].sort((a, b) => b[1].n - a[1].n).slice(0, 12).map(([k, v]) => [k.slice(0, 200), v.n, Math.round(v.ms)]);
    log({ event: 'counters', counters });
    log({ event: 'stacks', top: [...stacks].sort((a, b) => b[1] - a[1]).slice(0, 8) });
    log({ event: 'fs-stats', t: new Date().toISOString(), n, ms: Math.round(ms), distinct: stats.size, top });
  }, 20_000).unref();
  const session = new Session();
  session.connect();
  const startAt = Date.now();
  log({ event: 'host-start', pid: process.pid });
  setTimeout(() => {
    session.post('Profiler.enable', () => {
      session.post('Profiler.setSamplingInterval', { interval: 2000 }, () => {
        session.post('Profiler.start', () => log({ event: 'prof-start', pid: process.pid }));
      });
    });
  }, 5000).unref();
  const stop = (label: string): void => {
    session.post('Profiler.stop', (error, result) => {
      if (error || !result) return log({ event: 'prof-error', label, error: String(error) });
      const { nodes } = result.profile; const samples = result.profile.samples ?? []; const timeDeltas = result.profile.timeDeltas ?? [];
      const byId = new Map<number, (typeof nodes)[number]>();
      const parent = new Map<number, number>();
      for (const node of nodes) {
        byId.set(node.id, node);
        for (const child of node.children ?? []) parent.set(child, node.id);
      }
      const name = (id: number): string => {
        const f = byId.get(id)!.callFrame;
        return `${f.functionName || '(anon)'}@${f.url.split(/[\\/]/).slice(-2).join('/')}:${f.lineNumber + 1}`;
      };
      const self = new Map<string, number>();
      const incl = new Map<string, number>();
      let total = 0;
      samples.forEach((id: number, i: number) => {
        const dt = (timeDeltas[i] ?? 0) / 1000;
        total += dt;
        self.set(name(id), (self.get(name(id)) ?? 0) + dt);
        const seen = new Set<string>();
        for (let cur: number | undefined = id; cur !== undefined; cur = parent.get(cur)) {
          const n = name(cur);
          if (seen.has(n)) continue;
          seen.add(n);
          incl.set(n, (incl.get(n) ?? 0) + dt);
        }
      });
      const top = (m: Map<string, number>, n: number): [string, number][] =>
        [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => [k, Math.round(v)]);
      log({ event: 'prof-summary', label, pid: process.pid, totalMs: Math.round(total), wallMs: Date.now() - startAt, self: top(self, 25), inclusive: top(incl, 60) });
    });
  };
  let window = 0;
  const cycle = (): void => {
    stop('w' + window);
    if (++window >= 6) return;
    session.post('Profiler.start', () => setTimeout(cycle, 40_000).unref());
  };
  setTimeout(cycle, 45_000).unref();
}
