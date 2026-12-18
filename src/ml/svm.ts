/** One-vs-rest support vector machines in pure TypeScript. Deterministic (seeded). */
export type Vec = number[];
const rng = (a: number) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const dot = (a: Vec, b: Vec) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

type SparseEntry = { idx: number; val: number };
export interface Scored { label: string; score: number }
function toSparse(X: Vec[]): SparseEntry[][] {
  return X.map((row) => {
    const out: SparseEntry[] = [];
    for (let j = 0; j < row.length; j++) if (row[j] !== 0) out.push({ idx: j, val: row[j] });
    return out;
  });
}
function dotSparseDense(nz: SparseEntry[], dense: Vec): number {
  let s = 0;
  for (let i = 0; i < nz.length; i++) s += nz[i].val * dense[nz[i].idx];
  return s;
}

/* ---------- Linear SVM: Pegasos (stochastic sub-gradient descent on the hinge loss) ---------- */
export interface LinearSvm { labels: string[]; w: Vec[]; b: number[] }
export function trainLinearSvm(X: Vec[], y: string[], opts: { lambda?: number; epochs?: number; seed?: number } = {}): LinearSvm {
  const lambda = opts.lambda ?? 1e-4, epochs = opts.epochs ?? 30, r = rng(opts.seed ?? 1);
  const labels = [...new Set(y)].sort(), d = X[0]?.length ?? 0;
  const nz = toSparse(X);
  const w = labels.map(() => new Array<number>(d).fill(0)), b = labels.map(() => 0);
  labels.forEach((lab, k) => {
    const wk = w[k];
    let t = 0, scale = 1;
    for (let e = 0; e < epochs; e++) for (let s = 0; s < X.length; s++) {
      const i = Math.floor(r() * X.length), yi = y[i] === lab ? 1 : -1, eta = 1 / (lambda * ++t + 1);   // offset keeps early steps bounded
      const margin = yi * (scale * dotSparseDense(nz[i], wk) + b[k]);
      scale *= 1 - eta * lambda;
      if (scale < 1e-6) {
        for (let j = 0; j < d; j++) wk[j] *= scale;
        scale = 1;
      }
      if (margin < 1) {
        const step = (eta * yi) / scale;
        const rowNz = nz[i];
        for (let m = 0; m < rowNz.length; m++) wk[rowNz[m].idx] += step * rowNz[m].val;
        b[k] += eta * yi * 0.2;
      }
    }
    if (scale !== 1) for (let j = 0; j < d; j++) wk[j] *= scale;
  });
  return { labels, w, b };
}
export const scoreLinear = (m: LinearSvm, x: Vec): Scored[] => {
  const nz: SparseEntry[] = [];
  for (let j = 0; j < x.length; j++) if (x[j] !== 0) nz.push({ idx: j, val: x[j] });
  return m.labels
    .map((label, k) => ({ label, score: dotSparseDense(nz, m.w[k]) + m.b[k] }))
    .sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
};

/* ---------- Kernel SVM with RBF kernel: simplified SMO, one binary machine per class ---------- */
export interface RbfSvm { labels: string[]; gamma: number; sv: Vec[][]; coef: number[][]; b: number[] }
const svSqNormCache = new WeakMap<Vec, number>();
function vecSqNorm(v: Vec): number {
  const hit = svSqNormCache.get(v);
  if (hit !== undefined) return hit;
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  svSqNormCache.set(v, s);
  return s;
}

function smo(K: Float64Array, n: number, y: number[], C: number, tol: number, maxPass: number, r: () => number) {
  const alpha = new Array<number>(n).fill(0);
  const F = new Float64Array(n); // cached f(m) = b + sum_k alpha[k] * y[k] * K[k, m]
  let b = 0, passes = 0, guard = 0;
  while (passes < maxPass && guard++ < 200) {
    let changed = 0;
    for (let i = 0; i < n; i++) {
      const Ei = F[i] - y[i];
      if ((y[i] * Ei < -tol && alpha[i] < C) || (y[i] * Ei > tol && alpha[i] > 0)) {
        let j = Math.floor(r() * (n - 1)); if (j >= i) j++;
        const Ej = F[j] - y[j]; const ai = alpha[i], aj = alpha[j];
        const [L, H] = y[i] !== y[j] ? [Math.max(0, aj - ai), Math.min(C, C + aj - ai)] : [Math.max(0, ai + aj - C), Math.min(C, ai + aj)];
        if (L === H) continue;
        const eta = 2 * K[i * n + j] - K[i * n + i] - K[j * n + j]; if (eta >= 0) continue;
        let ajn = aj - (y[j] * (Ei - Ej)) / eta; ajn = Math.min(H, Math.max(L, ajn));
        if (Math.abs(ajn - aj) < 1e-5) continue;
        const ain = ai + y[i] * y[j] * (aj - ajn);
        const b1 = b - Ei - y[i] * (ain - ai) * K[i * n + i] - y[j] * (ajn - aj) * K[i * n + j];
        const b2 = b - Ej - y[i] * (ain - ai) * K[i * n + j] - y[j] * (ajn - aj) * K[j * n + j];
        const bNew = ain > 0 && ain < C ? b1 : ajn > 0 && ajn < C ? b2 : (b1 + b2) / 2;
        const db = bNew - b;
        const dAi = (ain - ai) * y[i];
        const dAj = (ajn - aj) * y[j];
        alpha[i] = ain; alpha[j] = ajn; b = bNew;
        const rowI = i * n, rowJ = j * n;
        for (let m = 0; m < n; m++) {
          F[m] += db + dAi * K[rowI + m] + dAj * K[rowJ + m];
        }
        changed++;
      }
    }
    passes = changed === 0 ? passes + 1 : 0;
  }
  return { alpha, b };
}
export function trainRbfSvm(X: Vec[], y: string[], opts: { C?: number; gamma?: number; seed?: number; maxRows?: number } = {}): RbfSvm {
  const maxRows = opts.maxRows ?? 1200;   // kernel matrix is n x n: cap rows (deterministic stride sample) to bound memory and time
  if (X.length > maxRows) { const step = X.length / maxRows; const keep = Array.from({ length: maxRows }, (_, i) => Math.floor(i * step)); X = keep.map((i) => X[i]); y = keep.map((i) => y[i]); }
  const n = X.length, C = opts.C ?? 10, r = rng(opts.seed ?? 1);
  const nz = toSparse(X);
  const sqNorm = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    const rowNz = nz[i];
    for (let m = 0; m < rowNz.length; m++) s += rowNz[m].val * rowNz[m].val;
    sqNorm[i] = s;
  }
  // Default gamma = 1 / mean squared distance between sampled training points: data-driven, label-free, so no leakage into evaluation.
  let gamma = opts.gamma ?? 0;
  if (!gamma) {
    let sum = 0, cnt = 0;
    const step = Math.max(1, Math.floor(n / 60));
    for (let i = 0; i < n; i += step) for (let j = i + step; j < n; j += step) {
      sum += Math.max(0, sqNorm[i] + sqNorm[j] - 2 * dotSparseDense(nz[i], X[j]));
      cnt++;
    }
    gamma = cnt && sum > 0 ? cnt / sum : 1;
  }
  const K = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    K[i * n + i] = 1;
    const nzi = nz[i], sni = sqNorm[i];
    for (let j = i + 1; j < n; j++) {
      const distSq = Math.max(0, sni + sqNorm[j] - 2 * dotSparseDense(nzi, X[j]));
      const v = Math.exp(-gamma * distSq);
      K[i * n + j] = v; K[j * n + i] = v;
    }
  }
  const labels = [...new Set(y)].sort(); const sv: Vec[][] = [], coef: number[][] = [], bs: number[] = [];
  for (const lab of labels) {
    const yy = y.map((v) => (v === lab ? 1 : -1)); const { alpha, b } = smo(K, n, yy, C, 1e-3, 3, r);
    const idx = alpha.map((a, i) => (a > 1e-8 ? i : -1)).filter((i) => i >= 0);
    sv.push(idx.map((i) => {
      svSqNormCache.set(X[i], sqNorm[i]);
      return X[i];
    }));
    coef.push(idx.map((i) => alpha[i] * yy[i]));
    bs.push(b);
  }
  return { labels, gamma, sv, coef, b: bs };
}
export const scoreRbf = (m: RbfSvm, x: Vec): Scored[] => {
  const nz: SparseEntry[] = [];
  let xNorm = 0;
  for (let j = 0; j < x.length; j++) {
    const v = x[j];
    if (v !== 0) {
      nz.push({ idx: j, val: v });
      xNorm += v * v;
    }
  }
  return m.labels
    .map((label, k) => {
      let s = m.b[k];
      const svk = m.sv[k];
      const ck = m.coef[k];
      for (let i = 0; i < svk.length; i++) {
        const sv = svk[i];
        const distSq = Math.max(0, vecSqNorm(sv) + xNorm - 2 * dotSparseDense(nz, sv));
        s += ck[i] * Math.exp(-m.gamma * distSq);
      }
      return { label, score: s };
    })
    .sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
};
