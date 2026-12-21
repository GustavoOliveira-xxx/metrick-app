/**
 * Estudo independente de preços de carro/moto por aplicativo (observações voluntárias moderadas).
 * preço = max(mínimo, a + b·km + c·min) × fator da faixa horária; regressão robusta de Huber (IRLS);
 * intervalo empírico P10–P90 dos resíduos relativos fora da amostra (validação cruzada 5 dobras).
 * Não reproduz algoritmo de empresa e não prevê demanda.
 */
export const CATEGORIES = ['CAR_STANDARD', 'CAR_COMFORT', 'MOTO'] as const;
export const MIN_SAMPLES = 30;
const HUBER_K = 1.345;

export interface Sample { km: number; min: number; amount: number; hour: number }
export interface ModelParams { intercept: number; perKm: number; perMin: number; minimum: number | null; hourFactors: Record<string, number>;
  residualP10: number; residualP90: number }

export function segment(hour: number) {
  if (hour >= 6 && hour < 9) return 'PICO_MANHA';
  if (hour >= 17 && hour < 20) return 'PICO_TARDE';
  if (hour >= 22 || hour < 5) return 'MADRUGADA';
  return 'DEMAIS';
}

export function quantile(values: number[], q: number) {
  const v = [...values].sort((a, b) => a - b);
  const pos = q * (v.length - 1), lo = Math.floor(pos), hi = Math.ceil(pos);
  return v[lo] + (v[hi] - v[lo]) * (pos - lo);
}
const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;

function solve(a: number[][]) {
  const n = 3;
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r][c]) > Math.abs(a[piv][c])) piv = r;
    [a[c], a[piv]] = [a[piv], a[c]];
    for (let r = 0; r < n; r++) {
      if (r === c || a[c][c] === 0) continue;
      const f = a[r][c] / a[c][c];
      for (let k = c; k <= n; k++) a[r][k] -= f * a[c][k];
    }
  }
  return [0, 1, 2].map((i) => (a[i][i] === 0 ? 0 : a[i][n] / a[i][i]));
}

export function huber(s: Sample[]) {
  const n = s.length, w = new Array(n).fill(1);
  let b = [0, 0, 0];
  for (let it = 0; it < 50; it++) {
    const a = [0, 1, 2].map(() => [0, 0, 0, 0]);
    s.forEach((x, i) => {
      const r = [1, x.km, x.min];
      for (let p = 0; p < 3; p++) { for (let q = 0; q < 3; q++) a[p][q] += w[i] * r[p] * r[q]; a[p][3] += w[i] * r[p] * x.amount; }
    });
    for (let p = 0; p < 3; p++) a[p][p] += 1e-9;
    const nb = solve(a);
    const res = s.map((x) => x.amount - (nb[0] + nb[1] * x.km + nb[2] * x.min));
    const abs = res.map(Math.abs).sort((p, q) => p - q);
    const scale = Math.max(abs[Math.floor(n / 2)] / 0.6745, 1e-6);
    res.forEach((r, i) => { const u = Math.abs(r) / scale; w[i] = u <= HUBER_K ? 1 : HUBER_K / u; });
    const delta = Math.abs(nb[0] - b[0]) + Math.abs(nb[1] - b[1]) + Math.abs(nb[2] - b[2]);
    b = nb;
    if (delta < 1e-7) break;
  }
  return b;
}

function predict(b: number[], x: Sample, minimum: number | null, factors: Record<string, number>) {
  let v = b[0] + b[1] * x.km + b[2] * x.min;
  if (minimum != null) v = Math.max(minimum, v);
  return v * (factors[segment(x.hour)] ?? 1);
}

/** Embaralhamento determinístico (semente fixa) para dobras reprodutíveis. */
function shuffle<T>(arr: T[], seed = 42) {
  const a = [...arr];
  let s = seed >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

export function fitModel(s: Sample[]): { params: ModelParams; metrics: Record<string, unknown> } {
  if (s.length < MIN_SAMPLES) throw new Error(`Amostras insuficientes: ${s.length} de no mínimo ${MIN_SAMPLES}.`);
  const beta = huber(s);
  const bySeg: Record<string, number[]> = {};
  for (const x of s) (bySeg[segment(x.hour)] ??= []).push(x.amount / Math.max(0.01, predict(beta, x, null, {})));
  const factors: Record<string, number> = {};
  for (const [k, v] of Object.entries(bySeg)) if (v.length >= 10) factors[k] = round(quantile(v, 0.5), 4);
  const short = s.filter((x) => x.km < 2.5).map((x) => x.amount);
  const minimum = short.length >= 5 ? quantile(short, 0.05) : null;
  const oof: number[] = [], ape: number[] = [];
  const k = 5, sh = shuffle(s);
  for (let f = 0; f < k; f++) {
    const train = sh.filter((_, i) => i % k !== f), test = sh.filter((_, i) => i % k === f);
    const b = huber(train);
    for (const x of test) { const p = predict(b, x, minimum, factors); oof.push(x.amount / p); ape.push(Math.abs(x.amount - p) / x.amount); }
  }
  const p10 = quantile(oof, 0.1), p90 = quantile(oof, 0.9);
  const covered = oof.filter((r) => r >= p10 && r <= p90).length;
  return {
    params: { intercept: round(beta[0], 4), perKm: round(beta[1], 4), perMin: round(beta[2], 4), minimum: minimum == null ? null : round(minimum, 2), hourFactors: factors,
      residualP10: round(p10, 4), residualP90: round(p90, 4) },
    metrics: { samples: s.length, cvFolds: k, mape: round(quantile(ape, 0.5), 4), intervalCoverage: round(covered / oof.length, 4),
      note: 'Erro mediano e cobertura medidos fora da amostra; o intervalo P10–P90 não é garantia de preço.' },
  };
}

export function applyModel(p: ModelParams, distanceMeters: number, durationSeconds: number, hour: number) {
  let v = p.intercept + p.perKm * (distanceMeters / 1000) + p.perMin * (durationSeconds / 60);
  if (p.minimum != null) v = Math.max(p.minimum, v);
  const seg = segment(hour);
  const f = p.hourFactors?.[seg];
  if (f != null) v *= f;
  return { center: v, low: v * p.residualP10, high: v * p.residualP90, segment: f != null ? seg : null };
}
