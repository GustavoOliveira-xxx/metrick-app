import type pg from 'pg';
import { q, tx } from '../core/db.js';
import { ApiError } from '../core/errors.js';
import { sha256 } from '../core/http.js';
import { nowLocal } from '../core/time.js';
import { invalidateFares } from '../cost/fares.js';
import { invalidateFuel } from '../cost/fuel.js';
import { invalidateRegions } from '../catalog/regions.js';

/**
 * Importação versionada (fluxo uniforme): importar (validar e guardar o arquivo como versão) → revisar avisos/erros →
 * ativar (materializar nas tabelas de consulta). Reimportar o mesmo arquivo é idempotente (checksum).
 * A rede GTFS e o grafo de caminhada são preparados pelo pipeline de dados e publicados com o código (ver docs).
 */
export const KINDS = ['TERRITORY', 'LAYER', 'FARE_TABLE', 'FUEL_PRICES'] as const;
export const LAYER_META: Record<string, [string, string, string]> = {
  escolas: ['Escolas', 'EQUIPMENT', 'Escolas e instituições de ensino mapeadas no OpenStreetMap.'],
  saude: ['Saúde', 'EQUIPMENT', 'Hospitais, clínicas, UBS e consultórios mapeados no OpenStreetMap.'],
  ciclovias: ['Ciclovias e ciclofaixas', 'MOBILITY', 'Infraestrutura cicloviária mapeada no OpenStreetMap.'],
  estacoes: ['Estações de metrô e trem', 'MOBILITY', 'Estações ferroviárias e de metrô mapeadas no OpenStreetMap.'],
  terminais: ['Terminais de ônibus', 'MOBILITY', 'Terminais de ônibus mapeados no OpenStreetMap.'],
  bicicletas: ['Bicicletas compartilhadas', 'MOBILITY', 'Estações de bicicletas compartilhadas mapeadas no OpenStreetMap.'],
  trilhos: ['Linhas de metrô e trem', 'MOBILITY', 'Traçado das linhas ferroviárias e de metrô no OpenStreetMap.'],
};
const VEHICULAR = /^(GASOLINA|ETANOL|OLEO DIESEL|GNV)/;

export interface ImportRequest { kind: string; sourceCode: string; subject?: string; regionId?: number | null; label?: string; data: any; sourceUrl?: string | null;
  collectedAt?: string | null; meta?: Record<string, unknown>; adminId?: number | null }

const features = (fc: any): any[] => (fc?.type === 'FeatureCollection' ? fc.features ?? [] : fc?.type === 'Feature' ? [fc] : []);
const text = (p: any, ...keys: string[]) => { for (const k of keys) if (p?.[k] != null && String(p[k]).trim()) return String(p[k]).trim(); return null; };
const intOr = (p: any, ...keys: string[]) => { for (const k of keys) if (Number.isFinite(Number(p?.[k])) && p[k] !== null && p[k] !== '') return Math.round(Number(p[k])); return null; };
const isMoney = (v: any, max: number) => typeof v === 'number' && v > 0 && v <= max;

interface FareItem { network: string; route: string | null; name: string; operator: string | null; amount: number; payment: string; sourceUrl: string | null; evidence: string | null }
interface RuleItem { firstKind: string; firstRef: string | null; secondKind: string; secondRef: string | null; total: number; payment: string; window: number | null;
  ordered: boolean; label: string | null; sourceUrl: string | null; evidence: string | null }

/** Formatos: (a) consulta pública EMTU gerada por data/scripts/fetch_emtu_fares.py; (b) genérico {validFrom, fares[], transferRules[]}. */
export function parseFares(root: any, warnings: string[]) {
  const fares: FareItem[] = [], rules: RuleItem[] = [];
  let validFrom: string;
  if (root?.lines) {
    validFrom = String(root.collectedAt ?? '').slice(0, 10) || nowLocal().slice(0, 10);
    const ev = `Tarifa Autorizada publicada na consulta de linhas da EMTU, coletada em ${validFrom}`;
    for (const [key, l] of Object.entries<any>(root.lines)) {
      const line = l.line ?? key, url = l.sourceUrl ?? null;
      if (typeof l.authorizedFare === 'number') fares.push({ network: 'ARTESP', route: line, name: `Linha ${line} · ${l.name ?? ''}`.trim(), operator: l.operator ?? null,
        amount: l.authorizedFare, payment: 'ANY', sourceUrl: url, evidence: ev });
      else warnings.push(`Linha ${line} sem tarifa autorizada publicada.`);
      for (const i of l.integrations ?? []) {
        const t = i.target ?? {};
        if (!['ROUTE', 'RAIL_LINE', 'ROUTE_SET', 'RAIL_NETWORK'].includes(t.type)) { warnings.push(`Integração não reconhecida na linha ${line}: ${t.label ?? ''}`); continue; }
        const ref = t.type === 'ROUTE' ? t.route : t.type === 'RAIL_LINE' ? t.railLine : t.type === 'ROUTE_SET' ? (t.routes ?? []).join(',') : null;
        const iev = `Quadro de Integrações da linha ${line} (EMTU), coletado em ${validFrom}`;
        if (typeof i.integratedFare === 'number') rules.push({ firstKind: 'ROUTE', firstRef: line, secondKind: t.type, secondRef: ref, total: i.integratedFare, payment: 'CARD',
          window: null, ordered: false, label: t.label ?? null, sourceUrl: url, evidence: iev });
        if (typeof i.integratedFareValeTransporte === 'number') rules.push({ firstKind: 'ROUTE', firstRef: line, secondKind: t.type, secondRef: ref,
          total: i.integratedFareValeTransporte, payment: 'VALE_TRANSPORTE', window: null, ordered: false, label: t.label ?? null, sourceUrl: url, evidence: iev });
      }
    }
  } else {
    validFrom = /^\d{4}-\d{2}-\d{2}$/.test(root?.validFrom ?? '') ? root.validFrom : nowLocal().slice(0, 10);
    for (const f of root?.fares ?? []) fares.push({ network: f.network ?? 'ARTESP', route: f.route ?? null, name: f.name ?? 'Tarifa', operator: f.operator ?? null,
      amount: Number(f.amount), payment: f.paymentCondition ?? 'ANY', sourceUrl: f.sourceUrl ?? null, evidence: f.evidence ?? null });
    for (const t of root?.transferRules ?? []) rules.push({ firstKind: t.firstKind ?? 'ROUTE', firstRef: t.firstRef ?? null, secondKind: t.secondKind ?? 'ROUTE',
      secondRef: t.secondRef ?? null, total: Number(t.totalAmount), payment: t.paymentCondition ?? 'CARD', window: Number.isInteger(t.windowMinutes) ? t.windowMinutes : null,
      ordered: t.ordered === true, label: t.label ?? null, sourceUrl: t.sourceUrl ?? null, evidence: t.evidence ?? null });
  }
  return { validFrom, fares, rules };
}

function validate(kind: string, subject: string, data: any, meta: Record<string, unknown>) {
  const warnings: string[] = [], errors: string[] = [], stats: Record<string, unknown> = {};
  let validFrom: string | null = null, validTo: string | null = null;
  try {
    if (kind === 'TERRITORY') {
      if (!['MUNICIPALITY', 'CENSUS_SECTOR'].includes(subject)) errors.push('Informe o recorte: MUNICIPALITY ou CENSUS_SECTOR.');
      let n = 0, noPop = 0, pop = 0;
      for (const f of features(data)) {
        if (!['Polygon', 'MultiPolygon'].includes(f.geometry?.type)) { errors.push(`Geometria não poligonal na feição ${n}.`); break; }
        if (!text(f.properties, 'code', 'CD_SETOR', 'CD_MUN', 'codigo')) { errors.push(`Feição sem código IBGE na posição ${n}.`); break; }
        const p = intOr(f.properties, 'population', 'pop', 'population2022');
        if (p == null) noPop++; else pop += p;
        n++;
      }
      if (!n) errors.push('Nenhuma feição encontrada.');
      if (noPop) warnings.push(`${noPop} unidade(s) sem população informada; indicadores ficarão parciais.`);
      Object.assign(stats, { units: n, population: pop });
    } else if (kind === 'LAYER') {
      if (!/^[a-z0-9_-]{2,48}$/.test(subject)) errors.push('Código da camada inválido (use letras minúsculas, números, _ ou -).');
      const types: Record<string, number> = {};
      const fs = features(data);
      fs.forEach((f) => { const t = f.geometry?.type ?? '?'; types[t] = (types[t] ?? 0) + 1; });
      if (!fs.length) errors.push('Nenhuma feição encontrada.');
      if (Object.keys(types).length > 1) warnings.push('Tipos de geometria mistos: ' + JSON.stringify(types));
      Object.assign(stats, { features: fs.length, geometryTypes: types });
      const m = LAYER_META[subject];
      meta.name ??= m?.[0] ?? subject; meta.category ??= m?.[1] ?? 'OTHER'; meta.description ??= m?.[2] ?? '';
      meta.geometryType = (Object.keys(types)[0] ?? 'Unknown').replace('Multi', '');
    } else if (kind === 'FARE_TABLE') {
      const t = parseFares(data, warnings);
      validFrom = t.validFrom;
      for (const f of t.fares) {
        if (!isMoney(f.amount, 100)) errors.push(`Valor de tarifa fora do intervalo plausível: ${f.route} = ${f.amount}`);
        if (!['ANY', 'CARD', 'VALE_TRANSPORTE', 'CASH'].includes(f.payment)) errors.push(`Condição de pagamento inválida: ${f.payment}`);
      }
      for (const r of t.rules) {
        if (!isMoney(r.total, 200)) errors.push(`Valor integrado fora do intervalo plausível: ${r.firstRef} → ${r.secondRef}`);
        if (!['CARD', 'VALE_TRANSPORTE'].includes(r.payment)) errors.push(`Condição de pagamento inválida na integração: ${r.payment}`);
      }
      if (!t.fares.length) errors.push('Nenhuma tarifa encontrada no arquivo.');
      Object.assign(stats, { fares: t.fares.length, transferRules: t.rules.length, validFrom: t.validFrom });
    } else if (kind === 'FUEL_PRICES') {
      let n = 0;
      const muns = new Set<string>();
      for (const p of data?.prices ?? []) {
        if (typeof p.mean !== 'number') { warnings.push(`Preço sem média: ${p.municipality ?? ''} ${p.product ?? ''}`); continue; }
        if (!VEHICULAR.test(p.product ?? '')) continue;
        if (p.mean <= 0 || p.mean > 50) errors.push(`Preço médio fora do intervalo plausível: ${p.product} = ${p.mean}`);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(p.periodStart ?? '') || !/^\d{4}-\d{2}-\d{2}$/.test(p.periodEnd ?? '')) { errors.push('Período inválido.'); break; }
        muns.add(String(p.municipalityCode));
        validFrom = !validFrom || p.periodStart < validFrom ? p.periodStart : validFrom;
        validTo = !validTo || p.periodEnd > validTo ? p.periodEnd : validTo;
        n++;
      }
      if (!n) errors.push('Nenhum preço encontrado.');
      Object.assign(stats, { prices: n, municipalities: muns.size, period: `${validFrom} a ${validTo}` });
    } else errors.push('Tipo não suportado.');
  } catch (e: any) {
    errors.push('Arquivo inválido: ' + (e?.message ?? String(e)));
  }
  return { warnings, errors, stats, validFrom, validTo };
}

export async function importDataset(r: ImportRequest) {
  if (!KINDS.includes(r.kind as any)) throw ApiError.validation('Tipo de conjunto de dados não suportado: ' + r.kind);
  if (r.data == null) throw ApiError.validation('Arquivo vazio.');
  const subject = (r.subject ?? '').trim();
  const raw = JSON.stringify(r.data);
  const checksum = sha256(raw);
  const src = (await q(`SELECT id FROM data_source WHERE code = $1`, [r.sourceCode]))[0];
  if (!src) throw ApiError.validation('Fonte de dados inexistente: ' + r.sourceCode);
  const dup = (await q(`SELECT id, status FROM dataset_version WHERE source_id = $1 AND kind = $2 AND subject = $3 AND checksum = $4 AND COALESCE(region_id,0) = COALESCE($5,0)
      AND status <> 'REJECTED'`, [src.id, r.kind, subject, checksum, r.regionId ?? null]))[0];
  if (dup) return { datasetVersionId: dup.id, duplicate: true, status: dup.status, stats: {}, warnings: ['Arquivo idêntico já importado (mesmo checksum).'], errors: [] };
  const meta = { ...(r.meta ?? {}) };
  const v = validate(r.kind, subject, r.data, meta);
  const status = v.errors.length ? 'REJECTED' : 'VALIDATED';
  const label = r.label?.trim() || `${r.kind}${subject ? ' ' + subject : ''} ${nowLocal().slice(0, 10)}`;
  const id = (await q(`INSERT INTO dataset_version(source_id, region_id, kind, version_label, subject, checksum, collected_at, valid_from, valid_to, status, coverage, stats,
      warnings, errors, source_url, payload, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
    [src.id, r.regionId ?? null, r.kind, label.slice(0, 120), subject, checksum, r.collectedAt ?? null, v.validFrom, v.validTo, status, JSON.stringify(meta),
      JSON.stringify(v.stats), JSON.stringify(v.warnings.slice(0, 200)), JSON.stringify(v.errors.slice(0, 200)), r.sourceUrl ?? null, status === 'REJECTED' ? null : raw,
      r.adminId ?? null]))[0].id;
  return { datasetVersionId: id, duplicate: false, status, stats: v.stats, warnings: v.warnings, errors: v.errors };
}

/** Ativa e materializa numa única transação; a versão anterior do mesmo tipo/fonte/recorte passa a SUPERSEDED. */
export async function activateDataset(id: number) {
  const kind = await tx(async (c) => {
    const row = (await c.query(`SELECT dv.id, dv.kind, dv.subject, dv.region_id, dv.status, dv.coverage, dv.payload, dv.source_id, s.code AS source_code
        FROM dataset_version dv JOIN data_source s ON s.id = dv.source_id WHERE dv.id = $1 FOR UPDATE`, [id])).rows[0];
    if (!row) throw ApiError.notFound('Versão de dados');
    if (row.status === 'ACTIVE') return row.kind;
    if (!['VALIDATED', 'SUPERSEDED'].includes(row.status) || row.payload == null) throw ApiError.conflict('Somente versões validadas podem ser ativadas.');
    await c.query(`UPDATE dataset_version SET status = 'SUPERSEDED' WHERE kind = $1 AND source_id = $2 AND subject = $3 AND COALESCE(region_id,0) = COALESCE($4,0)
        AND status = 'ACTIVE'`, [row.kind, row.source_id, row.subject, row.region_id]);
    await c.query(`UPDATE dataset_version SET status = 'ACTIVE', activated_at = now() WHERE id = $1`, [id]);
    await materialize(c, row);
    return row.kind;
  });
  invalidateFares(); invalidateFuel(); invalidateRegions();
  return kind;
}

async function materialize(c: pg.PoolClient, row: any) {
  const data = row.payload;
  const id = row.id;
  if (row.kind === 'TERRITORY') {
    for (const f of features(data)) {
      const p = f.properties ?? {};
      const code = text(p, 'code', 'CD_SETOR', 'CD_MUN', 'codigo')!;
      const parent = row.subject === 'CENSUS_SECTOR' && code.length >= 7 ? code.slice(0, 7) : null;
      const area = Number(text(p, 'area_km2', 'AREA_KM2'));
      await c.query(`INSERT INTO territory_unit(kind, code, name, parent_code, situation, population, households, area_km2, geom, dataset_version_id)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (kind, code) DO UPDATE SET name = EXCLUDED.name, parent_code = EXCLUDED.parent_code,
          situation = EXCLUDED.situation, population = EXCLUDED.population, households = EXCLUDED.households, area_km2 = EXCLUDED.area_km2, geom = EXCLUDED.geom,
          dataset_version_id = EXCLUDED.dataset_version_id`,
        [row.subject, code, text(p, 'name', 'NM_MUN', 'nome'), parent, text(p, 'situation', 'SITUACAO'), intOr(p, 'population', 'pop', 'population2022'),
          intOr(p, 'households', 'dom'), Number.isFinite(area) && area > 0 ? area : null, JSON.stringify(f.geometry), id]);
    }
  } else if (row.kind === 'LAYER') {
    if (row.region_id == null) throw ApiError.validation('Camadas exigem uma região.');
    const m = row.coverage ?? {};
    await c.query(`INSERT INTO map_layer(region_id, code, name, description, category, geometry_type, dataset_version_id, feature_count, data, active, updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,TRUE,now()) ON CONFLICT (region_id, code) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description,
        category = EXCLUDED.category, geometry_type = EXCLUDED.geometry_type, dataset_version_id = EXCLUDED.dataset_version_id, feature_count = EXCLUDED.feature_count,
        data = EXCLUDED.data, active = TRUE, updated_at = now()`,
      [row.region_id, row.subject, String(m.name ?? row.subject), String(m.description ?? ''), String(m.category ?? 'OTHER'), String(m.geometryType ?? 'Unknown'), id,
        features(data).length, JSON.stringify(data)]);
  } else if (row.kind === 'FARE_TABLE') {
    const origin = row.source_code === 'ADMIN_MANUAL' ? 'OFFICIAL_MANUAL' : 'OFFICIAL_IMPORT';
    const t = parseFares(data, []);
    const end = new Date(Date.parse(t.validFrom + 'T12:00:00Z') - 864e5).toISOString().slice(0, 10);
    const others = `dataset_version_id IN (SELECT dv.id FROM dataset_version dv WHERE dv.source_id = $3 AND dv.id <> $2)`;
    await c.query(`UPDATE fare_product SET status = 'RETIRED', valid_to = GREATEST(valid_from, $1::date) WHERE status = 'ACTIVE' AND ${others}`, [end, id, row.source_id]);
    await c.query(`UPDATE transfer_rule SET status = 'RETIRED', valid_to = GREATEST(valid_from, $1::date) WHERE status = 'ACTIVE' AND ${others}`, [end, id, row.source_id]);
    for (const f of t.fares)
      await c.query(`INSERT INTO fare_product(region_id, network, route_external_id, name, operator, amount, payment_condition, valid_from, origin, source_url, evidence,
          dataset_version_id, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'ACTIVE')`,
        [row.region_id, f.network, f.route, f.name.slice(0, 200), f.operator, f.amount.toFixed(2), f.payment, t.validFrom, origin, f.sourceUrl, f.evidence, id]);
    for (const r of t.rules)
      await c.query(`INSERT INTO transfer_rule(region_id, first_kind, first_ref, second_kind, second_ref, total_amount, payment_condition, window_minutes, ordered, priority,
          valid_from, origin, source_url, evidence, dataset_version_id, label, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,0,$10,$11,$12,$13,$14,$15,'ACTIVE')`,
        [row.region_id, r.firstKind, r.firstRef, r.secondKind, r.secondRef, r.total.toFixed(2), r.payment, r.window, r.ordered, t.validFrom, origin, r.sourceUrl, r.evidence, id,
          r.label?.slice(0, 200) ?? null]);
  } else if (row.kind === 'FUEL_PRICES') {
    for (const p of data.prices ?? []) {
      if (typeof p.mean !== 'number' || !VEHICULAR.test(p.product ?? '')) continue;
      await c.query(`INSERT INTO fuel_price(dataset_version_id, municipality_code, product, unit, mean_price, min_price, max_price, std_dev, stations, period_start, period_end)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [id, String(p.municipalityCode), p.product, p.unit ?? 'R$/l', p.mean, p.min ?? null, p.max ?? null, p.stdDev ?? null,
        p.stations ?? null, p.periodStart, p.periodEnd]);
    }
  }
}

export async function rejectDataset(id: number) {
  const r = await q(`UPDATE dataset_version SET status = 'REJECTED', payload = NULL WHERE id = $1 AND status IN ('PENDING','VALIDATED','SUPERSEDED') RETURNING id`, [id]);
  if (!r.length) throw ApiError.conflict('Apenas versões não ativas podem ser rejeitadas.');
}

export async function listDatasets() {
  return q(`SELECT dv.id, dv.kind, dv.subject, dv.version_label, dv.status, dv.checksum, dv.collected_at, dv.imported_at, dv.activated_at, dv.valid_from, dv.valid_to,
      dv.stats, dv.warnings, dv.errors, dv.source_url, s.code AS source_code, s.name AS source_name, r.code AS region_code
      FROM dataset_version dv JOIN data_source s ON s.id = dv.source_id LEFT JOIN region r ON r.id = dv.region_id ORDER BY dv.id DESC LIMIT 300`);
}

/** Registra no catálogo a rede GTFS publicada com o código (arquivo pré-processado), para histórico e transparência. */
export async function registerTransitFromManifest(manifest: { transit: Record<string, any> }, regionId: number | null) {
  for (const [code, t] of Object.entries(manifest.transit)) {
    const sourceCode = /_GTFS$/.test(code) ? code : code === 'artesp' ? 'ARTESP_GTFS' : code === 'sptrans' ? 'SPTRANS_GTFS' : null;
    if (!sourceCode) continue;
    const src = (await q(`SELECT id FROM data_source WHERE code = $1`, [sourceCode]))[0];
    if (!src) continue;
    const exists = (await q(`SELECT id FROM dataset_version WHERE source_id = $1 AND kind = 'GTFS' AND checksum = $2`, [src.id, t.checksum]))[0];
    if (exists) continue;
    await tx(async (c) => {
      await c.query(`UPDATE dataset_version SET status = 'SUPERSEDED' WHERE source_id = $1 AND kind = 'GTFS' AND status = 'ACTIVE'`, [src.id]);
      await c.query(`INSERT INTO dataset_version(source_id, region_id, kind, version_label, subject, checksum, collected_at, valid_from, valid_to, status, stats, warnings,
          source_url, activated_at) VALUES ($1,$2,'GTFS',$3,'',$4,$5,$6,$7,'ACTIVE',$8,$9,$10,now())`,
        [src.id, regionId, `${sourceCode.replace('_GTFS', '')} GTFS ${String(t.collectedAt).slice(0, 10)}`, t.checksum, t.collectedAt, t.calendarStart, t.calendarEnd,
          JSON.stringify(t.stats ?? {}), JSON.stringify(t.warnings ?? []), t.sourceUrl]);
    });
  }
}
