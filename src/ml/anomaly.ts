/** Time-series and tabular anomaly detectors. Pure, deterministic, dependency-free. */
const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const sd = (a: number[]) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) ** 2))); };

/** Baseline from the first `warmup` points; sigma never drops below Poisson noise sqrt(mean) so quiet stores do not alarm on a single extra report. */
export function baselineOf(series: number[], warmup: number) { const w = series.slice(0, warmup); const mu = mean(w); return { mu, sigma: Math.max(sd(w), Math.sqrt(Math.max(mu, 0.25))) }; }

/** EWMA control chart (Roberts, 1959). Alarm when the smoothed value exceeds mu + L * sigma_ewma(t). Detects small sustained drifts. */
export function ewma(series: number[], opts: { lambda?: number; L?: number; warmup?: number } = {}) {
  const lambda = opts.lambda ?? 0.25, L = opts.L ?? 3, warmup = opts.warmup ?? 14; const { mu, sigma } = baselineOf(series, warmup);
  let z = mu; const values: number[] = [], limits: number[] = [], alarms: number[] = [];
  series.forEach((x, t) => {
    z = lambda * x + (1 - lambda) * z;
    const lim = mu + L * sigma * Math.sqrt((lambda / (2 - lambda)) * (1 - (1 - lambda) ** (2 * (t + 1))));
    values.push(z); limits.push(lim); if (t >= warmup && z > lim) alarms.push(t);
  });
  return { mu, sigma, values, limits, alarms };
}

/** One-sided upper CUSUM (Page, 1954). S_t = max(0, S_{t-1} + (x - mu - k)); alarm when S_t > h. Detects sudden sustained increases and estimates when they began. */
export function cusum(series: number[], opts: { k?: number; h?: number; warmup?: number } = {}) {
  const warmup = opts.warmup ?? 14; const { mu, sigma } = baselineOf(series, warmup); const k = (opts.k ?? 0.5) * sigma, h = (opts.h ?? 5) * sigma;
  let s = 0, start = 0; const stat: number[] = [], alarms: { at: number; startedAt: number }[] = [];
  series.forEach((x, t) => {
    const prev = s; s = Math.max(0, s + (x - mu - k)); if (prev === 0 && s > 0) start = t; stat.push(s);
    if (t >= warmup && s > h) { alarms.push({ at: t, startedAt: start }); s = 0; }
  });
  return { mu, sigma, k, h, stat, alarms };
}

/* ---------- Isolation Forest (Liu, Ting, Zhou 2008) ---------- */
const rng = (a: number) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
type Node = { leaf: true; size: number } | { leaf: false; f: number; v: number; l: Node; r: Node };
const H = (n: number) => Math.log(n) + 0.5772156649;
const cFactor = (n: number) => (n > 2 ? 2 * H(n - 1) - (2 * (n - 1)) / n : n === 2 ? 1 : 0);
function build(X: number[][], depth: number, max: number, r: () => number): Node {
  if (depth >= max || X.length <= 1) return { leaf: true, size: X.length };
  const d = X[0].length; const f = Math.floor(r() * d); const col = X.map((x) => x[f]); const lo = Math.min(...col), hi = Math.max(...col);
  if (lo === hi) return { leaf: true, size: X.length };
  const v = lo + r() * (hi - lo);
  return { leaf: false, f, v, l: build(X.filter((x) => x[f] < v), depth + 1, max, r), r: build(X.filter((x) => x[f] >= v), depth + 1, max, r) };
}
const pathLen = (n: Node, x: number[], d = 0): number => (n.leaf ? d + cFactor(n.size) : pathLen(x[n.f] < n.v ? n.l : n.r, x, d + 1));
/** Returns anomaly scores in (0,1): about 0.5 is normal, near 1 is anomalous. Features are z-scored first so no metric dominates by scale. */
export function isolationForest(rows: number[][], opts: { trees?: number; sample?: number; seed?: number } = {}): number[] {
  if (rows.length < 4) return rows.map(() => 0.5);
  const d = rows[0].length, mu = Array.from({ length: d }, (_, j) => mean(rows.map((r) => r[j]))), sg = Array.from({ length: d }, (_, j) => sd(rows.map((r) => r[j])) || 1);
  const X = rows.map((r) => r.map((v, j) => (v - mu[j]) / sg[j]));
  const trees = opts.trees ?? 100, psi = Math.min(opts.sample ?? 256, X.length), max = Math.ceil(Math.log2(psi)), r = rng(opts.seed ?? 42);
  const forest: Node[] = [];
  for (let t = 0; t < trees; t++) { const idx = X.map((_, i) => i); for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; } forest.push(build(idx.slice(0, psi).map((i) => X[i]), 0, max, r)); }
  const c = cFactor(psi);
  return X.map((x) => 2 ** (-mean(forest.map((tr) => pathLen(tr, x))) / c));
}
