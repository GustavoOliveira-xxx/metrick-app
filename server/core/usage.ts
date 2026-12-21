import { hasDb, q } from './db.js';

/** Métricas agregadas de uso (contagens diárias; nenhum dado pessoal). */
const pending = new Map<string, number>();
let timer: NodeJS.Timeout | null = null;

export function inc(metric: string) {
  pending.set(metric, (pending.get(metric) ?? 0) + 1);
}

export async function flushUsage() {
  if (!pending.size || !hasDb()) return;
  const entries = [...pending.entries()];
  pending.clear();
  for (const [m, n] of entries) {
    await q(`INSERT INTO usage_metric(day, metric, count) VALUES ((now() AT TIME ZONE 'America/Sao_Paulo')::date, $1, $2)
             ON CONFLICT (day, metric) DO UPDATE SET count = usage_metric.count + EXCLUDED.count`, [m, n]).catch(() => {});
  }
}

export function scheduleFlush() {
  if (timer) return;
  timer = setTimeout(() => { timer = null; flushUsage(); }, 2000);
}
