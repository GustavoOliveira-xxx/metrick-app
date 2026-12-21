import { hasDb, one, q } from '../core/db.js';
import { ApiError } from '../core/errors.js';
import { orsConfigured } from '../routing/ors.js';
import { runtime } from '../routing/runtime.js';
import { nowLocal } from '../core/time.js';
import { allRegions } from './regions.js';

/** Catálogo público: regiões, camadas, fontes, métodos de custo e situação dos dados. */
export async function publicRegions() {
  return (await allRegions()).filter((r) => r.status === 'ACTIVE').map((r) => ({ code: r.code, name: r.name, municipalityCode: r.municipalityCode, isPilot: r.isPilot,
    timezone: r.timezone, boundary: r.boundary, routingExtent: r.extent, centroid: r.centroid, coverageNotes: r.coverageNotes,
    enabledModes: r.config?.enabledModes ?? null, rankingWeights: r.config?.rankingWeights ?? null }));
}

export async function publicLayers(regionCode?: string | null) {
  return (await q(`SELECT l.code, l.name, l.description, l.category, l.geometry_type, l.style, l.feature_count, l.updated_at, r.code AS region_code,
      dv.version_label, dv.collected_at, s.name AS source_name, s.attribution, s.license, s.url AS source_url
      FROM map_layer l JOIN region r ON r.id = l.region_id LEFT JOIN dataset_version dv ON dv.id = l.dataset_version_id LEFT JOIN data_source s ON s.id = dv.source_id
      WHERE l.active AND r.status = 'ACTIVE' AND ($1::text IS NULL OR r.code = $1) ORDER BY l.category, l.name`, [regionCode ?? null])).map((l) => ({
    code: l.code, name: l.name, description: l.description, category: l.category, geometryType: l.geometry_type, style: l.style, featureCount: l.feature_count,
    regionCode: l.region_code, updatedAt: l.updated_at, version: l.version_label, collectedAt: l.collected_at,
    source: l.source_name ? { name: l.source_name, attribution: l.attribution, license: l.license, url: l.source_url } : null }));
}

export async function layerData(code: string, regionCode?: string | null) {
  const r = await one(`SELECT l.data FROM map_layer l JOIN region r ON r.id = l.region_id WHERE l.code = $1 AND l.active AND ($2::text IS NULL OR r.code = $2)
      ORDER BY r.is_pilot DESC LIMIT 1`, [code, regionCode ?? null]);
  if (!r?.data) throw ApiError.notFound('Camada');
  return r.data;
}

export async function sources() {
  return q(`SELECT s.code, s.name, s.publisher, s.url, s.license, s.attribution, s.description,
      (SELECT json_agg(json_build_object('kind', dv.kind, 'subject', dv.subject, 'version', dv.version_label, 'collectedAt', dv.collected_at, 'validFrom', dv.valid_from,
         'validTo', dv.valid_to, 'sourceUrl', dv.source_url) ORDER BY dv.kind, dv.subject) FROM dataset_version dv WHERE dv.source_id = s.id AND dv.status = 'ACTIVE') AS active_versions
      FROM data_source s ORDER BY s.name`);
}

export async function costMethods() {
  const today = nowLocal().slice(0, 10);
  const methods = await q(`SELECT code, mode, name, formula, unit, assumptions, limitations, enabled FROM cost_method WHERE enabled ORDER BY mode, code`);
  const params = await q(`SELECT v.method_code, v.version, v.params, v.evidence_type, v.source, v.valid_from, v.valid_to, r.code AS region_code
      FROM cost_parameter_version v LEFT JOIN region r ON r.id = v.region_id WHERE v.status = 'PUBLISHED' AND v.valid_from <= $1 AND (v.valid_to IS NULL OR v.valid_to >= $1)`, [today]);
  return methods.map((m) => ({ ...m, publishedParameters: params.filter((p) => p.method_code === m.code).map((p) => ({ version: p.version, regionCode: p.region_code,
    params: p.params, evidenceType: p.evidence_type, source: p.source, validFrom: p.valid_from, validTo: p.valid_to })) }));
}

/** Situação operacional dos dados e integrações (sem segredos). */
export async function dataStatus() {
  const rt = runtime();
  const today = nowLocal().slice(0, 10);
  const transit = Object.entries(rt.manifest.transit).map(([code, t]) => ({ code, collectedAt: t.collectedAt, generatedAt: t.generatedAt, calendarStart: t.calendarStart,
    calendarEnd: t.calendarEnd, sourceUrl: t.sourceUrl, coversToday: !!t.calendarEnd && today <= t.calendarEnd && (!t.calendarStart || today >= t.calendarStart),
    daysUntilCalendarEnd: t.calendarEnd ? Math.round((Date.parse(t.calendarEnd) - Date.parse(today)) / 864e5) : null, stats: t.stats, warnings: t.warnings }));
  let fuel = null, fares = null;
  if (hasDb()) {
    fuel = await one(`SELECT dv.version_label, dv.collected_at, dv.valid_from, dv.valid_to, dv.source_url FROM dataset_version dv WHERE dv.kind = 'FUEL_PRICES' AND dv.status = 'ACTIVE'
        ORDER BY dv.activated_at DESC LIMIT 1`);
    fares = await one(`SELECT count(*)::int AS products, max(created_at) AS updated FROM fare_product WHERE status = 'ACTIVE'`);
  }
  return { now: nowLocal(), database: hasDb(), routing: { walkGraph: !!rt.walk, walkChecksum: rt.walkChecksum?.slice(0, 12) ?? null, loadedAt: rt.loadedAt, loadError: rt.loadError },
    transit, fuelPrices: fuel, fares, roadRouting: { provider: 'openrouteservice', configured: orsConfigured() } };
}
