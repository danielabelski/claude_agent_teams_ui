// PROBE ONLY (ci/win-probe-r2): CPU profile summary of the Host process.
import { Session } from 'node:inspector';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

const marker = 'C:\\probe-prof-enable';
if (process.platform === 'win32' && existsSync(marker)) {
  const out = readFileSync(marker, 'utf8').trim();
  const log = (value: unknown): void => {
    try { appendFileSync(out, JSON.stringify(value) + '\n'); } catch { /* probe only */ }
  };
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
