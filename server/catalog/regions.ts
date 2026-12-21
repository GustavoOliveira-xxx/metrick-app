import { hasDb, q } from '../core/db.js';
import { pointInGeometry } from '../core/geo.js';

/** Regiões configuradas no painel (nada fixo no código): limite, extensão de roteamento, município e configuração. */
export interface Region { id: number; code: string; name: string; municipalityCode: string | null; status: string; isPilot: boolean; timezone: string;
  boundary: any | null; extent: number[] | null; centroid: number[] | null; config: Record<string, any>; coverageNotes: string | null }

let cache: { at: number; regions: Region[]; muns: { code: string; name: string; geom: any }[] } | null = null;
export function invalidateRegions() { cache = null; }

async function load() {
  if (cache && Date.now() - cache.at < 60_000) return cache;
  if (!hasDb()) return (cache = { at: Date.now(), regions: [], muns: [] });
  const regions = (await q(`SELECT id, code, name, municipality_code, status, is_pilot, timezone, boundary, routing_extent, centroid, config, coverage_notes
      FROM region ORDER BY is_pilot DESC, name`)).map((r) => ({ id: r.id, code: r.code, name: r.name, municipalityCode: r.municipality_code, status: r.status,
    isPilot: r.is_pilot, timezone: r.timezone, boundary: r.boundary, extent: r.routing_extent, centroid: r.centroid, config: r.config ?? {}, coverageNotes: r.coverage_notes }));
  const muns = (await q(`SELECT code, name, geom FROM territory_unit WHERE kind = 'MUNICIPALITY' AND geom IS NOT NULL`)).map((r) => ({ code: r.code, name: r.name, geom: r.geom }));
  return (cache = { at: Date.now(), regions, muns });
}

export async function allRegions() { return (await load()).regions; }
export async function activeRegions() { return (await load()).regions.filter((r) => r.status === 'ACTIVE'); }

const inBbox = (b: number[] | null, lat: number, lon: number) => !!b && lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3];

/** Região ativa cuja área de roteamento contém o ponto (limite municipal ou extensão ampliada). */
export async function extentContaining(lat: number, lon: number) {
  for (const r of await activeRegions()) if ((r.boundary && pointInGeometry(lon, lat, r.boundary)) || inBbox(r.extent, lat, lon)) return r;
  return null;
}
export async function boundaryContaining(lat: number, lon: number) {
  for (const r of await activeRegions()) if (r.boundary && pointInGeometry(lon, lat, r.boundary)) return r;
  return null;
}
export async function municipalityAt(lat: number, lon: number) {
  for (const m of (await load()).muns) if (pointInGeometry(lon, lat, m.geom)) return { code: m.code, name: m.name };
  return null;
}
export async function municipalityName(code: string) {
  return (await load()).muns.find((m) => m.code === code)?.name ?? null;
}
