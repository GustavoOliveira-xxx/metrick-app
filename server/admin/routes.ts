import { config } from '../core/config.js';
import { one, q, tx } from '../core/db.js';
import { ApiError } from '../core/errors.js';
import { clientKey, type Ctx, type Router } from '../core/http.js';
import { invalidateFares } from '../cost/fares.js';
import { invalidateParams, mapParam, withParamOverride } from '../cost/params.js';
import { estimateCost } from '../cost/estimate.js';
import { orsQuotaStatus } from '../routing/ors.js';
import { runtime } from '../routing/runtime.js';
import { dataStatus } from '../catalog/public.js';
import { invalidateRegions } from '../catalog/regions.js';
import { allNotices, saveNotice } from '../community/notices.js';
import { listContributions, moderate, moderationHistory } from '../community/contributions.js';
import { fit, listModels, listObservations, observationSummary, publishModel, setModelStatus } from '../pricestudy/service.js';
import { invalidateIndicators, runIndicators } from '../indicators/service.js';
import { activateDataset, importDataset, listDatasets, rejectDataset } from './datasets.js';
import { audit, auditLog } from './audit.js';
import { changePassword, createAdmin, login, logout } from './auth.js';

/** Recursos protegidos do painel. Nenhuma fórmula é editável por texto executável: só parâmetros numéricos versionados. */
const id = (c: Ctx) => { const n = Number(c.params.id); if (!Number.isInteger(n) || n <= 0) throw ApiError.validation('Identificador inválido.'); return n; };
const me = (c: Ctx) => c.admin!.id;
const isDate = (s: any) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const money = (v: any, max: number, name: string) => { const n = Number(v); if (!Number.isFinite(n) || n < 0 || n > max) throw ApiError.validation(`${name}: valor inválido.`); return n.toFixed(2); };
const PARAM_KEYS: Record<string, string[]> = {
  TAXI_OFFICIAL: ['flagFare', 'perKm', 'perKmFlag2', 'perHourStopped', 'flag2Hours', 'flag2Sundays'],
  BIKE_SHARE: ['unlockFee', 'perMinute', 'includedMinutes'],
  CAR_FUEL: ['referenceKmPerLiter', 'referenceKmPerLiter_GASOLINA_COMUM', 'referenceKmPerLiter_ETANOL', 'referenceKmPerLiter_GNV', 'referenceKmPerLiter_DIESEL_S10'],
  MOTO_FUEL: ['referenceKmPerLiter', 'referenceKmPerLiter_GASOLINA_COMUM', 'referenceKmPerLiter_ETANOL'],
  EMISSION_FACTORS: ['GASOLINA_COMUM', 'GASOLINA_ADITIVADA', 'ETANOL', 'DIESEL', 'DIESEL_S10', 'GNV', 'ELECTRICITY'],
};

function cleanParams(method: string, p: any) {
  const keys = PARAM_KEYS[method];
  if (!keys) throw ApiError.validation('Este método não usa parâmetros publicados no painel (valores vêm de fonte oficial importada ou do visitante).');
  if (!p || typeof p !== 'object') throw ApiError.validation('Parâmetros ausentes.');
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) {
    if (!keys.includes(k)) throw ApiError.validation(`Parâmetro não reconhecido para ${method}: ${k}`);
    if (k === 'flag2Hours') { if (v !== '' && v != null) { if (!/^\d{1,2}-\d{1,2}$/.test(String(v))) throw ApiError.validation('flag2Hours deve ser como 20-6.'); out[k] = String(v); } continue; }
    if (k === 'flag2Sundays') { out[k] = v === true || v === 'true'; continue; }
    if (v === '' || v == null) continue;
    const n = Number(String(v).replace(',', '.'));
    if (!Number.isFinite(n) || n < 0 || n > 1000) throw ApiError.validation(`Valor inválido para ${k}.`);
    out[k] = n;
  }
  if (!Object.keys(out).length) throw ApiError.validation('Informe ao menos um parâmetro.');
  return out;
}

async function dispatchDataWorkflow(gtfsUrl?: string) {
  const { token, repo, workflow, ref } = config.github;
  if (gtfsUrl && !/^https:\/\/[^\s]{8,500}$/.test(gtfsUrl)) throw ApiError.validation('URL do GTFS deve começar com https://.');
  if (!token || !repo) throw ApiError.unavailable('NOT_CONFIGURED',
    'Atualização automática não configurada. Rode o fluxo "Atualizar dados" no GitHub Actions ou configure GITHUB_DATA_WORKFLOW_TOKEN e GITHUB_REPOSITORY_SLUG.');
  const r = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'MetriCK', 'X-GitHub-Api-Version': '2022-11-28' },
    body: JSON.stringify({ ref, inputs: gtfsUrl ? { gtfs_url: gtfsUrl } : {} }) });
  if (r.status !== 204) throw ApiError.unavailable('UPSTREAM', `O GitHub recusou o disparo da atualização (HTTP ${r.status}).`);
}

export function adminRoutes(r: Router) {
  // ---------------------------------------------------------------- sessão
  r.post('/admin/auth/login', async (c) => login(c.body?.username, c.body?.password, clientKey(c, 'admin')));
  r.add('POST', '/admin/auth/logout', async (c) => { await logout(c.token, c.admin?.id ?? null); return { ok: true }; }, true);
  r.add('GET', '/admin/auth/me', (c) => c.admin, true);
  r.add('POST', '/admin/auth/password', async (c) => { await changePassword(me(c), c.body?.current, c.body?.next); return { ok: true, message: 'Senha alterada. Entre novamente.' }; }, true);
  r.add('GET', '/admin/users', () => q(`SELECT id, username, display_name, status, last_login_at, created_at FROM admin_user ORDER BY id`), true);
  r.add('POST', '/admin/users', async (c) => ({ id: await createAdmin(String(c.body?.username ?? ''), String(c.body?.displayName ?? ''), String(c.body?.password ?? ''), me(c)) }), true);
  r.add('POST', '/admin/users/:id/status', async (c) => {
    const s = c.body?.status;
    if (!['ACTIVE', 'DISABLED'].includes(s)) throw ApiError.validation('Situação inválida.');
    if (id(c) === me(c) && s === 'DISABLED') throw ApiError.validation('Você não pode desativar o próprio acesso.');
    await q(`UPDATE admin_user SET status = $1 WHERE id = $2`, [s, id(c)]);
    if (s === 'DISABLED') await q(`DELETE FROM admin_session WHERE admin_id = $1`, [id(c)]);
    await audit(me(c), 'SET_ADMIN_STATUS', 'admin_user', id(c), { status: s });
    return { ok: true };
  }, true);

  // ---------------------------------------------------------------- resumo
  r.add('GET', '/admin/summary', async () => {
    const [pending, usage, notices, observations, models] = await Promise.all([
      one(`SELECT (SELECT count(*)::int FROM contribution WHERE status IN ('PENDING','NEEDS_CHECK')) AS contributions,
                  (SELECT count(*)::int FROM price_observation WHERE status IN ('PENDING','NEEDS_CHECK')) AS observations`),
      q(`SELECT day, metric, count FROM usage_metric WHERE day >= CURRENT_DATE - 30 ORDER BY day, metric`),
      one(`SELECT count(*)::int AS n FROM public_notice WHERE active AND (ends_at IS NULL OR ends_at > now())`),
      observationSummary(),
      q(`SELECT category, version, status, sample_count, published_at FROM model_version WHERE status = 'PUBLISHED'`),
    ]);
    return { pending, usage, activeNotices: notices?.n ?? 0, observations, publishedModels: models, ors: orsQuotaStatus(), data: await dataStatus(),
      githubDataWorkflow: !!(config.github.token && config.github.repo) };
  }, true);
  r.add('POST', '/admin/data/refresh', async (c) => {
    const gtfsUrl = c.body?.gtfsUrl ? String(c.body.gtfsUrl).trim() : undefined;
    await dispatchDataWorkflow(gtfsUrl); await audit(me(c), 'DISPATCH_DATA_UPDATE', 'dataset', null, { gtfsUrl: gtfsUrl ?? null }); return { ok: true };
  }, true);

  // ---------------------------------------------------------------- regiões
  r.add('GET', '/admin/regions', () => q(`SELECT id, code, name, municipality_code, timezone, status, is_pilot, routing_extent, config, coverage_notes, updated_at,
      boundary IS NOT NULL AS has_boundary FROM region ORDER BY is_pilot DESC, name`), true);
  r.add('POST', '/admin/regions', async (c) => {
    const b = c.body ?? {};
    const code = String(b.code ?? '').trim().toLowerCase();
    if (!/^[a-z0-9-]{3,64}$/.test(code)) throw ApiError.validation('Código inválido (letras minúsculas, números e hífen).');
    if (!String(b.name ?? '').trim()) throw ApiError.validation('Nome obrigatório.');
    if (b.municipalityCode && !/^\d{7}$/.test(b.municipalityCode)) throw ApiError.validation('Código IBGE do município deve ter 7 dígitos.');
    const mun = b.municipalityCode ? await one(`SELECT geom FROM territory_unit WHERE kind = 'MUNICIPALITY' AND code = $1`, [b.municipalityCode]) : null;
    const rid = (await q(`INSERT INTO region(code, name, municipality_code, status, boundary, config, coverage_notes) VALUES ($1,$2,$3,'DRAFT',$4,$5,$6) RETURNING id`,
      [code, String(b.name).trim().slice(0, 160), b.municipalityCode ?? null, mun?.geom ? JSON.stringify(mun.geom) : null, JSON.stringify({}), b.coverageNotes ?? null]))[0].id;
    await audit(me(c), 'CREATE_REGION', 'region', rid, { code });
    invalidateRegions();
    return { id: rid };
  }, true);
  r.add('POST', '/admin/regions/:id', async (c) => {
    const b = c.body ?? {};
    const cur = await one(`SELECT * FROM region WHERE id = $1`, [id(c)]);
    if (!cur) throw ApiError.notFound('Região');
    const status = b.status ?? cur.status;
    if (!['DRAFT', 'ACTIVE', 'INACTIVE'].includes(status)) throw ApiError.validation('Situação inválida.');
    let extent = cur.routing_extent;
    if (b.routingExtent !== undefined) {
      const e = b.routingExtent;
      if (e !== null && !(Array.isArray(e) && e.length === 4 && e.every(Number.isFinite) && e[0] < e[2] && e[1] < e[3])) throw ApiError.validation('Extensão: [lonMín, latMín, lonMáx, latMáx].');
      extent = e;
    }
    const cfg = { ...(cur.config ?? {}) };
    if (b.enabledModes !== undefined) cfg.enabledModes = Array.isArray(b.enabledModes) ? b.enabledModes.map(String) : undefined;
    if (b.rankingWeights !== undefined) {
      const w = b.rankingWeights ?? {};
      for (const k of ['cost', 'time', 'walking', 'transfers']) if (w[k] != null && !(Number(w[k]) >= 0 && Number(w[k]) <= 1)) throw ApiError.validation('Pesos devem estar entre 0 e 1.');
      cfg.rankingWeights = Object.fromEntries(Object.entries(w).filter(([, v]) => v != null).map(([k, v]) => [k, Number(v)]));
    }
    if (status === 'ACTIVE' && !cur.boundary && !extent) throw ApiError.validation('Para ativar, a região precisa de limite municipal ou extensão de roteamento.');
    await q(`UPDATE region SET name = $1, status = $2, routing_extent = $3, config = $4, coverage_notes = $5, updated_at = now() WHERE id = $6`,
      [String(b.name ?? cur.name).slice(0, 160), status, extent == null ? null : JSON.stringify(extent), JSON.stringify(cfg), b.coverageNotes ?? cur.coverage_notes, id(c)]);
    await audit(me(c), 'UPDATE_REGION', 'region', id(c), { status, enabledModes: cfg.enabledModes, rankingWeights: cfg.rankingWeights });
    invalidateRegions();
    return { ok: true };
  }, true);

  // ---------------------------------------------------------------- transporte e tarifas
  r.add('GET', '/admin/transit/routes', async () => {
    const net = runtime().net;
    const fares = await q(`SELECT route_external_id, amount, origin, payment_condition FROM fare_product WHERE status = 'ACTIVE' AND route_external_id IS NOT NULL`);
    return (net?.f.routes ?? []).map((rt) => {
      const off = fares.filter((f) => f.route_external_id === rt.id);
      const official = off.find((f) => f.payment_condition === 'ANY') ?? off[0];
      return { id: rt.id, shortName: rt.short, longName: rt.long, network: rt.network, servesPilot: rt.servesPilot, gtfsFare: rt.fare,
        officialFare: official ? Number(official.amount) : null, officialOrigin: official?.origin ?? null,
        discrepancy: official && rt.fare != null && Math.abs(Number(official.amount) - rt.fare) > 0.004 };
    });
  }, true);
  r.add('GET', '/admin/fares', async () => ({
    products: await q(`SELECT f.*, r.code AS region_code FROM fare_product f LEFT JOIN region r ON r.id = f.region_id ORDER BY f.status, f.network, f.route_external_id NULLS FIRST, f.id DESC LIMIT 1000`),
    rules: await q(`SELECT t.*, r.code AS region_code FROM transfer_rule t LEFT JOIN region r ON r.id = t.region_id ORDER BY t.status, t.first_ref, t.id DESC LIMIT 2000`),
  }), true);
  r.add('POST', '/admin/fares/products', async (c) => {
    const b = c.body ?? {};
    if (!['ARTESP', 'SPTRANS', 'RAIL', 'MUNICIPAL', 'OTHER'].includes(b.network)) throw ApiError.validation('Rede inválida.');
    if (!String(b.evidence ?? '').trim() || !String(b.sourceUrl ?? '').trim()) throw ApiError.validation('Informe a URL da fonte oficial e a evidência (documento, portaria, data).');
    if (!isDate(b.validFrom) || (b.validTo && !isDate(b.validTo))) throw ApiError.validation('Vigência inválida.');
    if (!['ANY', 'CARD', 'VALE_TRANSPORTE', 'CASH'].includes(b.paymentCondition ?? 'ANY')) throw ApiError.validation('Condição de pagamento inválida.');
    const nid = (await q(`INSERT INTO fare_product(region_id, network, route_external_id, name, operator, amount, payment_condition, valid_from, valid_to, origin, source_url, evidence)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'OFFICIAL_MANUAL',$10,$11) RETURNING id`,
      [b.regionId ?? null, b.network, b.route?.trim() || null, String(b.name ?? 'Tarifa').slice(0, 200), b.operator ?? null, money(b.amount, 100, 'Tarifa'),
        b.paymentCondition ?? 'ANY', b.validFrom, b.validTo || null, String(b.sourceUrl).slice(0, 500), String(b.evidence).slice(0, 1000)]))[0].id;
    await audit(me(c), 'CREATE_FARE', 'fare_product', nid, { route: b.route, amount: b.amount, validFrom: b.validFrom });
    invalidateFares();
    return { id: nid };
  }, true);
  r.add('POST', '/admin/fares/products/:id/retire', async (c) => {
    const x = await q(`UPDATE fare_product SET status = 'RETIRED', valid_to = COALESCE(valid_to, CURRENT_DATE) WHERE id = $1 AND status = 'ACTIVE' RETURNING id`, [id(c)]);
    if (!x.length) throw ApiError.conflict('Tarifa já aposentada ou inexistente.');
    await audit(me(c), 'RETIRE_FARE', 'fare_product', id(c), {});
    invalidateFares();
    return { ok: true };
  }, true);
  r.add('POST', '/admin/fares/rules', async (c) => {
    const b = c.body ?? {};
    const kinds = ['ROUTE', 'RAIL_NETWORK', 'RAIL_LINE', 'ROUTE_SET'];
    if (!kinds.includes(b.firstKind) || !kinds.includes(b.secondKind)) throw ApiError.validation('Tipo de trecho inválido.');
    if (!['CARD', 'VALE_TRANSPORTE'].includes(b.paymentCondition)) throw ApiError.validation('Condição de pagamento inválida.');
    if (!String(b.evidence ?? '').trim() || !String(b.sourceUrl ?? '').trim()) throw ApiError.validation('Informe a URL da fonte oficial e a evidência.');
    if (!isDate(b.validFrom)) throw ApiError.validation('Início de vigência inválido.');
    const win = b.windowMinutes === '' || b.windowMinutes == null ? null : Number(b.windowMinutes);
    if (win != null && !(Number.isInteger(win) && win > 0 && win <= 480)) throw ApiError.validation('Janela em minutos inválida.');
    const nid = (await q(`INSERT INTO transfer_rule(region_id, first_kind, first_ref, second_kind, second_ref, total_amount, payment_condition, window_minutes, ordered, priority,
        valid_from, valid_to, origin, source_url, evidence, label) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'OFFICIAL_MANUAL',$13,$14,$15) RETURNING id`,
      [b.regionId ?? null, b.firstKind, b.firstRef || null, b.secondKind, b.secondRef || null, money(b.totalAmount, 200, 'Valor integrado'), b.paymentCondition, win,
        b.ordered === true, Number(b.priority) || 10, b.validFrom, b.validTo || null, String(b.sourceUrl).slice(0, 500), String(b.evidence).slice(0, 1000), b.label ?? null]))[0].id;
    await audit(me(c), 'CREATE_TRANSFER_RULE', 'transfer_rule', nid, { first: b.firstRef, second: b.secondRef, total: b.totalAmount });
    invalidateFares();
    return { id: nid };
  }, true);
  r.add('POST', '/admin/fares/rules/:id/retire', async (c) => {
    const x = await q(`UPDATE transfer_rule SET status = 'RETIRED', valid_to = COALESCE(valid_to, CURRENT_DATE) WHERE id = $1 AND status = 'ACTIVE' RETURNING id`, [id(c)]);
    if (!x.length) throw ApiError.conflict('Regra já aposentada ou inexistente.');
    await audit(me(c), 'RETIRE_TRANSFER_RULE', 'transfer_rule', id(c), {});
    invalidateFares();
    return { ok: true };
  }, true);

  // ---------------------------------------------------------------- métodos e parâmetros de custo
  r.add('GET', '/admin/cost/methods', async () => (await q(`SELECT code, mode, name, formula, unit, assumptions, limitations, enabled FROM cost_method ORDER BY code`))
    .map((m) => ({ ...m, parameterKeys: PARAM_KEYS[m.code] ?? null })), true);
  r.add('GET', '/admin/cost/versions', (c) => q(`SELECT v.id, v.method_code, v.region_id, r.name AS region_name, v.version, v.params, v.evidence_type, v.source, v.valid_from,
      v.valid_to, v.status, v.notes, v.created_at, v.published_at, u.username AS created_by FROM cost_parameter_version v LEFT JOIN region r ON r.id = v.region_id
      LEFT JOIN admin_user u ON u.id = v.created_by WHERE ($1::text IS NULL OR v.method_code = $1) ORDER BY v.method_code, v.version DESC`, [c.query.get('method')]), true);
  r.add('POST', '/admin/cost/versions', async (c) => {
    const b = c.body ?? {};
    const method = String(b.methodCode ?? '');
    if (!(await one(`SELECT 1 FROM cost_method WHERE code = $1`, [method]))) throw ApiError.validation('Método de custo inexistente.');
    const params = cleanParams(method, b.params);
    if (!String(b.source ?? '').trim()) throw ApiError.validation('Informe a fonte/evidência dos parâmetros.');
    if (!['OFFICIAL', 'STUDY', 'REFERENCE'].includes(b.evidenceType)) throw ApiError.validation('Tipo de evidência inválido.');
    if (!isDate(b.validFrom) || (b.validTo && (!isDate(b.validTo) || b.validTo < b.validFrom))) throw ApiError.validation('Vigência inválida.');
    const nid = await tx(async (cl) => {
      const v = (await cl.query(`SELECT COALESCE(MAX(version),0)+1 AS v FROM cost_parameter_version WHERE method_code = $1 AND COALESCE(region_id,0) = COALESCE($2,0)`,
        [method, b.regionId ?? null])).rows[0].v;
      return (await cl.query(`INSERT INTO cost_parameter_version(method_code, region_id, version, params, evidence_type, source, valid_from, valid_to, status, notes, created_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'DRAFT',$9,$10) RETURNING id`, [method, b.regionId ?? null, v, JSON.stringify(params), b.evidenceType, String(b.source).slice(0, 2000),
        b.validFrom, b.validTo || null, b.notes ?? null, me(c)])).rows[0].id;
    });
    await audit(me(c), 'CREATE_COST_DRAFT', 'cost_parameter_version', nid, { method, params });
    return { id: nid };
  }, true);
  r.add('POST', '/admin/cost/versions/:id/publish', async (c) => {
    await tx(async (cl) => {
      const v = (await cl.query(`SELECT * FROM cost_parameter_version WHERE id = $1 FOR UPDATE`, [id(c)])).rows[0];
      if (!v) throw ApiError.notFound('Versão de parâmetros');
      if (v.status !== 'DRAFT') throw ApiError.conflict('Somente rascunhos podem ser publicados.');
      await cl.query(`UPDATE cost_parameter_version SET status = 'RETIRED', valid_to = GREATEST(valid_from, $1::date - 1) WHERE method_code = $2
          AND COALESCE(region_id,0) = COALESCE($3,0) AND status = 'PUBLISHED'`, [v.valid_from, v.method_code, v.region_id]);
      await cl.query(`UPDATE cost_parameter_version SET status = 'PUBLISHED', published_at = now() WHERE id = $1`, [id(c)]);
    });
    invalidateParams();
    await audit(me(c), 'PUBLISH_COST_PARAMS', 'cost_parameter_version', id(c), {});
    return { ok: true };
  }, true);
  r.add('POST', '/admin/cost/versions/:id/retire', async (c) => {
    const x = await q(`UPDATE cost_parameter_version SET status = 'RETIRED', valid_to = COALESCE(valid_to, CURRENT_DATE) WHERE id = $1 AND status IN ('PUBLISHED','DRAFT') RETURNING id`, [id(c)]);
    if (!x.length) throw ApiError.conflict('Versão já aposentada ou inexistente.');
    invalidateParams();
    await audit(me(c), 'RETIRE_COST_PARAMS', 'cost_parameter_version', id(c), {});
    return { ok: true };
  }, true);
  r.add('POST', '/admin/cost/simulate', async (c) => {
    const b = c.body ?? {};
    const row = b.versionId ? await one(`SELECT id, method_code, region_id, version, params, evidence_type, source, valid_from, valid_to, status FROM cost_parameter_version WHERE id = $1`, [b.versionId]) : null;
    if (b.versionId && !row) throw ApiError.notFound('Versão de parâmetros');
    const run = () => estimateCost(b);
    const result = row ? await withParamOverride(mapParam(row), run) : await run();
    return { ...result, simulatedWith: row ? `${row.method_code} v${row.version} (${row.status ?? 'rascunho'})` : 'versões publicadas' };
  }, true);

  // ---------------------------------------------------------------- dados e indicadores
  r.add('GET', '/admin/sources', () => q(`SELECT id, code, name, publisher, url, license, attribution, description FROM data_source ORDER BY name`), true);
  r.add('GET', '/admin/datasets', () => listDatasets(), true);
  r.add('POST', '/admin/datasets/import', async (c) => {
    const b = c.body ?? {};
    const res = await importDataset({ kind: b.kind, sourceCode: b.sourceCode, subject: b.subject, regionId: b.regionId ?? null, label: b.label, data: b.data,
      sourceUrl: b.sourceUrl ?? null, collectedAt: b.collectedAt ?? null, meta: b.meta ?? {}, adminId: me(c) });
    await audit(me(c), 'IMPORT_DATASET', 'dataset_version', res.datasetVersionId, { kind: b.kind, source: b.sourceCode, status: res.status });
    return res;
  }, true);
  r.add('POST', '/admin/datasets/:id/activate', async (c) => {
    const kind = await activateDataset(id(c));
    await audit(me(c), 'ACTIVATE_DATASET', 'dataset_version', id(c), { kind });
    return { ok: true, kind, hint: kind === 'LAYER' || kind === 'TERRITORY' ? 'Recalcule os indicadores para refletir os novos dados.' : null };
  }, true);
  r.add('POST', '/admin/datasets/:id/reject', async (c) => { await rejectDataset(id(c)); await audit(me(c), 'REJECT_DATASET', 'dataset_version', id(c), {}); return { ok: true }; }, true);
  r.add('POST', '/admin/indicators/run', async (c) => {
    const res = await runIndicators(c.body?.regionCode);
    invalidateIndicators();
    await audit(me(c), 'RUN_INDICATORS', 'indicator_run', res.runId, { values: res.values });
    return res;
  }, true);
  r.add('GET', '/admin/indicators/runs', () => q(`SELECT id, started_at, finished_at, status, inputs, active, message FROM indicator_run ORDER BY id DESC LIMIT 50`), true);
  r.add('POST', '/admin/indicators/runs/:id/activate', async (c) => {
    const x = await q(`SELECT id FROM indicator_run WHERE id = $1 AND status = 'SUCCEEDED'`, [id(c)]);
    if (!x.length) throw ApiError.notFound('Cálculo');
    await q(`UPDATE indicator_run SET active = (id = $1)`, [id(c)]);
    invalidateIndicators();
    await audit(me(c), 'ACTIVATE_INDICATOR_RUN', 'indicator_run', id(c), {});
    return { ok: true };
  }, true);

  // ---------------------------------------------------------------- comunidade e avisos
  r.add('GET', '/admin/contributions', (c) => listContributions(c.query.get('status')), true);
  r.add('POST', '/admin/contributions/:id/moderate', async (c) => {
    await moderate('CONTRIBUTION', id(c), c.body?.decision, c.body?.reason ?? null, c.body?.publishedChange ?? null, me(c));
    await audit(me(c), 'MODERATE_CONTRIBUTION', 'contribution', id(c), { decision: c.body?.decision });
    return { ok: true };
  }, true);
  r.add('GET', '/admin/contributions/:id/history', (c) => moderationHistory('CONTRIBUTION', id(c)), true);
  r.add('GET', '/admin/observations', (c) => listObservations(c.query.get('status'), Math.min(1000, Number(c.query.get('limit') ?? 300))), true);
  r.add('POST', '/admin/observations/:id/moderate', async (c) => {
    await moderate('PRICE_OBSERVATION', id(c), c.body?.decision, c.body?.reason ?? null, null, me(c));
    await audit(me(c), 'MODERATE_OBSERVATION', 'price_observation', id(c), { decision: c.body?.decision });
    return { ok: true };
  }, true);
  r.add('GET', '/admin/notices', () => allNotices(), true);
  r.add('POST', '/admin/notices', async (c) => { const nid = await saveNotice(null, c.body ?? {}, me(c)); await audit(me(c), 'CREATE_NOTICE', 'public_notice', nid, {}); return { id: nid }; }, true);
  r.add('POST', '/admin/notices/:id', async (c) => { await saveNotice(id(c), c.body ?? {}, me(c)); await audit(me(c), 'UPDATE_NOTICE', 'public_notice', id(c), {}); return { ok: true }; }, true);

  // ---------------------------------------------------------------- estudo de preços
  r.add('GET', '/admin/models', () => listModels(), true);
  r.add('POST', '/admin/models/fit', async (c) => { const m = await fit(String(c.body?.category ?? ''), c.body?.regionId ?? null, me(c)); await audit(me(c), 'FIT_MODEL', 'model_version', m.id, {}); return m; }, true);
  r.add('POST', '/admin/models/:id/publish', async (c) => { await publishModel(id(c)); await audit(me(c), 'PUBLISH_MODEL', 'model_version', id(c), {}); return { ok: true }; }, true);
  r.add('POST', '/admin/models/:id/status', async (c) => { await setModelStatus(id(c), c.body?.status); await audit(me(c), 'SET_MODEL_STATUS', 'model_version', id(c), { status: c.body?.status }); return { ok: true }; }, true);

  r.add('GET', '/admin/audit', (c) => auditLog(Number(c.query.get('limit') ?? 200)), true);
}
