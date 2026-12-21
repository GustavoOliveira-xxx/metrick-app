import { hasDb, q, tx } from '../core/db.js';
import { ApiError } from '../core/errors.js';
import { runtime } from '../routing/runtime.js';
import { computeIndicators, type Unit } from './compute.js';

/** Executa o cálculo dos indicadores da região piloto e ativa o novo resultado (o anterior fica no histórico). */
export async function runIndicators(regionCode?: string) {
  const region = (await q(`SELECT id, code, municipality_code FROM region WHERE status = 'ACTIVE' AND ($1::text IS NULL OR code = $1) ORDER BY is_pilot DESC LIMIT 1`,
    [regionCode ?? null]))[0];
  if (!region?.municipality_code) throw ApiError.validation('Nenhuma região ativa com município definido.');
  const munRow = (await q(`SELECT code, geom, population, area_km2 FROM territory_unit WHERE kind = 'MUNICIPALITY' AND code = $1`, [region.municipality_code]))[0];
  if (!munRow?.geom) throw ApiError.validation('Limite municipal não importado.');
  const sectors: Unit[] = (await q(`SELECT code, geom, population, area_km2 FROM territory_unit WHERE kind = 'CENSUS_SECTOR' AND parent_code = $1`, [region.municipality_code]))
    .map((s) => ({ kind: 'CENSUS_SECTOR', code: s.code, geom: s.geom, population: s.population, areaKm2: Number(s.area_km2) }));
  const areaSum = sectors.reduce((a, s) => a + s.areaKm2, 0);
  const mun: Unit = { kind: 'MUNICIPALITY', code: munRow.code, geom: munRow.geom, population: munRow.population, areaKm2: areaSum || Number(munRow.area_km2) || 0 };
  const layer = async (code: string) => (await q(`SELECT data FROM map_layer WHERE region_id = $1 AND code = $2 AND active`, [region.id, code]))[0]?.data?.features ?? [];
  const cycle = (await layer('ciclovias')).flatMap((f: any) => (f.geometry?.type === 'LineString' ? [f.geometry.coordinates] : f.geometry?.type === 'MultiLineString' ? f.geometry.coordinates : []));
  const pts = (fs: any[]) => fs.filter((f) => f.geometry?.type === 'Point').map((f) => f.geometry.coordinates);
  const rt = runtime();
  const t0 = Date.now();
  const values = computeIndicators({ municipality: mun, sectors, net: rt.net, walk: rt.walk, cycleLines: cycle, schools: pts(await layer('escolas')), health: pts(await layer('saude')) });
  const inputs = { region: region.code, transit: Object.fromEntries(Object.entries(rt.manifest.transit).map(([k, v]) => [k, { collectedAt: v.collectedAt, checksum: v.checksum.slice(0, 12) }])),
    walkGraph: rt.walkChecksum?.slice(0, 12) ?? null, sectors: sectors.length, ms: Date.now() - t0 };
  return tx(async (c) => {
    const run = (await c.query(`INSERT INTO indicator_run(status, inputs, finished_at, message) VALUES ('SUCCEEDED', $1, now(), $2) RETURNING id`,
      [JSON.stringify(inputs), `${values.length} valores calculados`])).rows[0].id;
    const chunk = 500;
    for (let i = 0; i < values.length; i += chunk) {
      const part = values.slice(i, i + chunk);
      const params: unknown[] = [];
      const rows = part.map((v, k) => { params.push(v.indicator, v.kind, v.code, v.value, v.status, v.note, run); const b = k * 7; return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7})`; });
      await c.query(`INSERT INTO indicator_value(indicator_code, scope_kind, scope_code, value, value_status, note, run_id) VALUES ${rows.join(',')}`, params);
    }
    await c.query(`UPDATE indicator_run SET active = (id = $1)`, [run]);
    return { runId: run, values: values.length, inputs };
  });
}

let cache: { at: number; key: string; v: any } | null = null;
export function invalidateIndicators() { cache = null; }

export async function publicIndicators() {
  if (!hasDb()) return { run: null, indicators: [] };
  if (cache && cache.key === 'all' && Date.now() - cache.at < 300_000) return cache.v;
  const run = (await q(`SELECT id, finished_at, inputs FROM indicator_run WHERE active LIMIT 1`))[0] ?? null;
  const defs = await q(`SELECT code, name, unit, category, definition, methodology, limitations, higher_is_better, version FROM mobility_indicator WHERE active ORDER BY category, name`);
  const vals = run ? await q(`SELECT v.indicator_code, v.scope_kind, v.scope_code, v.value, v.value_status, v.note, t.name FROM indicator_value v
      LEFT JOIN territory_unit t ON t.kind = v.scope_kind AND t.code = v.scope_code WHERE v.run_id = $1 AND v.scope_kind = 'MUNICIPALITY'`, [run.id]) : [];
  const sectorCodes = run ? new Set((await q(`SELECT DISTINCT indicator_code FROM indicator_value WHERE run_id = $1 AND scope_kind = 'CENSUS_SECTOR'`, [run.id])).map((r) => r.indicator_code)) : new Set();
  const v = { run: run ? { id: run.id, computedAt: run.finished_at, inputs: run.inputs } : null,
    indicators: defs.map((d) => ({ ...d, sectorMap: sectorCodes.has(d.code), values: vals.filter((x) => x.indicator_code === d.code).map((x) => ({ scopeKind: x.scope_kind,
      scopeCode: x.scope_code, scopeName: x.name, value: x.value == null ? null : Number(x.value), status: x.value_status, note: x.note })) })) };
  cache = { at: Date.now(), key: 'all', v };
  return v;
}

export async function sectorMap(code: string) {
  const run = (await q(`SELECT id FROM indicator_run WHERE active LIMIT 1`))[0];
  if (!run) throw ApiError.notFound('Cálculo de indicadores');
  const rows = await q(`SELECT t.code, t.geom, t.population, t.situation, v.value, v.value_status FROM indicator_value v JOIN territory_unit t ON t.kind = 'CENSUS_SECTOR'
      AND t.code = v.scope_code WHERE v.run_id = $1 AND v.indicator_code = $2 AND v.scope_kind = 'CENSUS_SECTOR'`, [run.id, code]);
  if (!rows.length) throw ApiError.notFound('Indicador por setor');
  return { type: 'FeatureCollection', features: rows.map((r) => ({ type: 'Feature', geometry: r.geom,
    properties: { code: r.code, value: r.value == null ? null : Number(r.value), status: r.value_status, population: r.population, situation: r.situation } })) };
}
