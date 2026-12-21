import { AsyncLocalStorage } from 'node:async_hooks';
import { hasDb, q } from '../core/db.js';

/** Parâmetros de custo versionados (rascunho → publicado → aposentado). Apenas versões PUBLICADAS e vigentes entram nos cálculos públicos. */
export interface Param { id: number; methodCode: string; regionId: number | null; version: number; params: Record<string, unknown>; evidenceType: string;
  source: string; validFrom: string; validTo: string | null }

export const label = (p: Param) => `${p.methodCode} v${p.version}`;
export function num(p: Param | null | undefined, k: string): number | null {
  const v = p?.params[k];
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim()) { const n = Number(v.replace(',', '.')); return Number.isFinite(n) ? n : null; }
  return null;
}

const cache = new Map<string, { at: number; v: Param | null }>();
export function invalidateParams() { cache.clear(); }

export function mapParam(r: any): Param {
  return { id: r.id, methodCode: r.method_code, regionId: r.region_id, version: r.version, params: r.params ?? {}, evidenceType: r.evidence_type,
    source: r.source, validFrom: r.valid_from, validTo: r.valid_to };
}

/** Simulação no painel: substitui a versão publicada de um método por um rascunho apenas dentro da chamada. */
const overrides = new AsyncLocalStorage<Map<string, Param>>();
export function withParamOverride<T>(p: Param, fn: () => Promise<T>) { return overrides.run(new Map([[p.methodCode, p]]), fn); }

export async function published(method: string, regionId: number | null, date: string): Promise<Param | null> {
  const ov = overrides.getStore()?.get(method);
  if (ov) return ov;
  if (!hasDb()) return null;
  const key = `${method}:${regionId}:${date}`;
  const c = cache.get(key);
  if (c && Date.now() - c.at < 300_000) return c.v;
  const rows = await q(`SELECT id, method_code, region_id, version, params, evidence_type, source, valid_from, valid_to FROM cost_parameter_version
     WHERE method_code = $1 AND status = 'PUBLISHED' AND (region_id = $2 OR region_id IS NULL) AND valid_from <= $3 AND (valid_to IS NULL OR valid_to >= $3)
     ORDER BY (region_id IS NULL), version DESC LIMIT 1`, [method, regionId, date]);
  const v = rows[0] ? mapParam(rows[0]) : null;
  cache.set(key, { at: Date.now(), v });
  return v;
}
