import { hasDb, one, q, tx } from '../core/db.js';
import { ApiError } from '../core/errors.js';
import { nowLocal } from '../core/time.js';
import { applyModel, CATEGORIES, fitModel, MIN_SAMPLES, type ModelParams, type Sample } from './model.js';
import { newProtocol } from '../community/protocol.js';

export interface Observation { kind: string; category: string; provider?: string | null; originZone?: string | null; destinationZone?: string | null;
  distanceMeters: number; durationSeconds: number; observedDate: string; hourBand: number; weekday: number; amount: number; tollIncluded?: boolean | null;
  extrasAmount?: number | null }

export async function submitObservation(o: Observation, regionId: number | null) {
  if (!CATEGORIES.includes(o.category as any)) throw ApiError.validation('Categoria inválida.');
  if (!['QUOTE', 'PAID'].includes(o.kind)) throw ApiError.validation('Tipo de observação inválido.');
  if (!(o.amount > 0 && o.amount <= 2000)) throw ApiError.validation('Valor fora do intervalo aceito (até R$ 2.000,00).');
  if (!(o.distanceMeters >= 200 && o.distanceMeters <= 200_000 && o.durationSeconds >= 60 && o.durationSeconds <= 6 * 3600))
    throw ApiError.validation('Distância ou duração fora do intervalo aceito.');
  if (!Number.isInteger(o.hourBand) || o.hourBand < 0 || o.hourBand > 23 || !Number.isInteger(o.weekday) || o.weekday < 1 || o.weekday > 7)
    throw ApiError.validation('Faixa horária ou dia da semana inválido.');
  const today = nowLocal().slice(0, 10);
  const d = new Date(o.observedDate + 'T12:00:00Z'), t = new Date(today + 'T12:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(o.observedDate) || isNaN(+d) || (+d - +t) / 864e5 > 1 || (+t - +d) / 864e5 > 120)
    throw ApiError.validation('A data da observação deve ser dos últimos 120 dias.');
  const perKm = o.amount / (o.distanceMeters / 1000);
  let status = perKm > 25 || perKm < 0.5 ? 'NEEDS_CHECK' : 'PENDING';
  const dup = await one(`SELECT id FROM price_observation WHERE category = $1 AND amount = $2 AND observed_date = $3 AND hour_band = $4
      AND COALESCE(origin_zone,'') = COALESCE($5,'') AND COALESCE(destination_zone,'') = COALESCE($6,'') LIMIT 1`,
    [o.category, o.amount.toFixed(2), o.observedDate, o.hourBand, o.originZone ?? null, o.destinationZone ?? null]);
  if (dup) status = 'NEEDS_CHECK';
  const protocol = newProtocol('OBS');
  await q(`INSERT INTO price_observation(protocol, region_id, kind, category, provider, origin_zone, destination_zone, distance_m, duration_s, observed_date, hour_band,
      weekday, amount, toll_included, extras_amount, consent, status, duplicate_of) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,TRUE,$16,$17)`,
    [protocol, regionId, o.kind, o.category, o.provider ?? null, o.originZone ?? null, o.destinationZone ?? null, Math.round(o.distanceMeters), Math.round(o.durationSeconds),
      o.observedDate, o.hourBand, o.weekday, o.amount.toFixed(2), o.tollIncluded ?? null, o.extrasAmount == null ? null : o.extrasAmount.toFixed(2), status, dup?.id ?? null]);
  return { protocol, status };
}

export async function listObservations(status: string | null, limit: number) {
  return q(`SELECT id, protocol, kind, category, provider, origin_zone, destination_zone, distance_m, duration_s, observed_date, hour_band, weekday, amount,
      toll_included, extras_amount, status, duplicate_of, created_at, round(amount / NULLIF(distance_m / 1000.0, 0), 2) AS amount_per_km
      FROM price_observation WHERE ($1::text IS NULL OR status = $1) ORDER BY id DESC LIMIT $2`, [status, limit]);
}

export async function observationSummary() {
  return { byStatus: await q(`SELECT status, category, count(*)::int AS n FROM price_observation GROUP BY status, category ORDER BY status, category`), minSamples: MIN_SAMPLES };
}

export async function fit(category: string, regionId: number | null, adminId: number) {
  if (!CATEGORIES.includes(category as any)) throw ApiError.validation('Categoria inválida.');
  const rows = await q(`SELECT distance_m / 1000.0 AS km, duration_s / 60.0 AS min, (amount - COALESCE(extras_amount, 0)) AS amount, hour_band, observed_date
      FROM price_observation WHERE status = 'APPROVED' AND category = $1 AND ($2::bigint IS NULL OR region_id = $2 OR region_id IS NULL)
      AND observed_date >= CURRENT_DATE - 180`, [category, regionId]);
  if (rows.length < MIN_SAMPLES) throw ApiError.validation(`Amostras aprovadas insuficientes: ${rows.length} de no mínimo ${MIN_SAMPLES} (últimos 180 dias).`);
  const s: Sample[] = rows.map((r) => ({ km: Number(r.km), min: Number(r.min), amount: Number(r.amount), hour: r.hour_band }));
  const { params, metrics } = fitModel(s);
  const dates = rows.map((r) => r.observed_date as string).sort();
  return tx(async (c) => {
    const v = (await c.query(`SELECT COALESCE(MAX(version),0)+1 AS v FROM model_version WHERE category = $1 AND COALESCE(region_id,0) = COALESCE($2,0)`, [category, regionId])).rows[0].v;
    const id = (await c.query(`INSERT INTO model_version(category, region_id, version, method, params, metrics, segments, sample_count, period_from, period_to, status, created_by)
        VALUES ($1,$2,$3,'HUBER_IRLS_LINEAR_KM_MIN',$4,$5,$6,$7,$8,$9,'DRAFT',$10) RETURNING id`,
      [category, regionId, v, JSON.stringify(params), JSON.stringify(metrics), JSON.stringify(Object.keys(params.hourFactors)), s.length, dates[0], dates[dates.length - 1], adminId])).rows[0].id;
    return { id, version: v, params, metrics };
  });
}

export async function listModels() {
  return q(`SELECT id, category, region_id, version, method, params, metrics, sample_count, period_from, period_to, status, created_at, published_at
      FROM model_version ORDER BY category, version DESC`);
}

export async function publishModel(id: number) {
  await tx(async (c) => {
    const m = (await c.query(`SELECT category, region_id, status FROM model_version WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!m) throw ApiError.notFound('Modelo');
    if (m.status !== 'DRAFT') throw ApiError.conflict('Somente rascunhos podem ser publicados.');
    await c.query(`UPDATE model_version SET status = 'RETIRED' WHERE category = $1 AND COALESCE(region_id,0) = COALESCE($2,0) AND status = 'PUBLISHED'`, [m.category, m.region_id]);
    await c.query(`UPDATE model_version SET status = 'PUBLISHED', published_at = now() WHERE id = $1`, [id]);
  });
  modelCache.clear();
}

export async function setModelStatus(id: number, status: string) {
  if (!['RETIRED', 'REJECTED'].includes(status)) throw ApiError.validation('Situação inválida.');
  const r = await q(`UPDATE model_version SET status = $1 WHERE id = $2 RETURNING id`, [status, id]);
  if (!r.length) throw ApiError.notFound('Modelo');
  modelCache.clear();
}

const modelCache = new Map<string, { at: number; v: any }>();

export async function estimate(category: string, regionId: number | null, distanceMeters: number, durationSeconds: number, hour: number) {
  if (!hasDb()) return null;
  const key = category + ':' + regionId;
  let c = modelCache.get(key);
  if (!c || Date.now() - c.at > 300_000) {
    const r = await one(`SELECT id, version, params, metrics, sample_count, period_from, period_to FROM model_version
        WHERE category = $1 AND status = 'PUBLISHED' AND (region_id = $2 OR region_id IS NULL) ORDER BY (region_id IS NULL), version DESC LIMIT 1`, [category, regionId]);
    c = { at: Date.now(), v: r ?? null };
    modelCache.set(key, c);
  }
  const m = c.v;
  if (!m) return null;
  const e = applyModel(m.params as ModelParams, distanceMeters, durationSeconds, hour);
  return { ...e, modelId: m.id, version: m.version, samples: m.sample_count, metrics: m.metrics, periodFrom: m.period_from, periodTo: m.period_to };
}
