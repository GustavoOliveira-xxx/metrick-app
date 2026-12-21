import { config } from './core/config.js';
import { hasDb } from './core/db.js';
import { ApiError } from './core/errors.js';
import { clientKey, errorResponse, json, newRequestId, rateLimit, Router, type Ctx } from './core/http.js';
import { flushUsage, inc } from './core/usage.js';
import { compare, parseQuery } from './journey/service.js';
import { estimateCost } from './cost/estimate.js';
import { costMethods, dataStatus, layerData, publicLayers, publicRegions, sources } from './catalog/public.js';
import { reversePlace, searchPlaces } from './catalog/geocode.js';
import { extentContaining } from './catalog/regions.js';
import { listRoutes, listStops, routeDetail, stopDetail } from './transit/query.js';
import { activeNotices } from './community/notices.js';
import { contributionStatus, submitContribution } from './community/contributions.js';
import { publicIndicators, sectorMap } from './indicators/service.js';
import { allFuelPrices } from './cost/fuel.js';
import { resolve } from './admin/auth.js';
import { adminRoutes } from './admin/routes.js';
import { runtime } from './routing/runtime.js';

/** API REST do MetriCK (/api/v1). Uma única função serverless atende todas as rotas. */
const router = new Router();
const CACHE_PUBLIC = { 'Cache-Control': 'public, max-age=300, s-maxage=600, stale-while-revalidate=3600' };
const cached = (data: unknown, headers = CACHE_PUBLIC) => json(data, 200, headers);
const num = (v: string | null) => (v == null || v === '' ? undefined : Number(v));
const needDb = () => { if (!hasDb()) throw ApiError.unavailable('DATABASE_NOT_CONFIGURED', 'Banco de dados não configurado.'); };

router.get('/health', () => {
  const rt = runtime();
  return json({ status: rt.loadError ? 'DEGRADED' : 'UP', database: hasDb(), walkGraph: !!rt.walk, transit: !!rt.net, loadedAt: rt.loadedAt }, 200, { 'Cache-Control': 'no-store' });
});
router.post('/journeys/compare', async (c) => {
  rateLimit(clientKey(c, 'compare'), config.limits.comparePerMinute, config.limits.comparePerMinute);
  needDb();
  return json(await compare(parseQuery(c.body)), 200, { 'Cache-Control': 'no-store' });
});
router.post('/costs/estimate', async (c) => { rateLimit(clientKey(c, 'estimate'), 30, 30); needDb(); return estimateCost(c.body); });
router.get('/cost-methods', async () => cached(await costMethods()));
router.get('/fuel-prices', async () => cached(await allFuelPrices()));
router.get('/regions', async () => cached(await publicRegions()));
router.get('/layers', async (c) => cached(await publicLayers(c.query.get('region'))));
router.get('/layers/:code/data', async (c) => json(await layerData(c.params.code, c.query.get('region')), 200,
  { ...CACHE_PUBLIC, 'Content-Type': 'application/geo+json; charset=utf-8' }));
router.get('/sources', async () => cached(await sources()));
router.get('/status', async () => json(await dataStatus(), 200, { 'Cache-Control': 'public, max-age=60, s-maxage=120' }));
router.get('/indicators', async () => cached(await publicIndicators()));
router.get('/indicators/:code/sectors', async (c) => cached(await sectorMap(c.params.code)));
router.get('/transit/routes', (c) => cached(listRoutes(c.query)));
router.get('/transit/routes/:id', async (c) => json(await routeDetail(c.params.id, c.query), 200, { 'Cache-Control': 'public, max-age=120, s-maxage=300' }));
router.get('/routes/:id', async (c) => json(await routeDetail(c.params.id, c.query), 200, { 'Cache-Control': 'public, max-age=120, s-maxage=300' }));
router.get('/transit/stops', (c) => cached(listStops(c.query)));
router.get('/stops', (c) => cached(listStops(c.query)));
router.get('/transit/stops/:id', async (c) => json(await stopDetail(c.params.id, c.query), 200, { 'Cache-Control': 'public, max-age=60' }));
router.get('/public-notices', async (c) => json(await activeNotices(c.query.get('region')), 200, { 'Cache-Control': 'public, max-age=60, s-maxage=60' }));
router.get('/geocode/search', async (c) => {
  rateLimit(clientKey(c, 'geocode'), config.limits.geocodePerMinute, config.limits.geocodePerMinute);
  return json(await searchPlaces(String(c.query.get('q') ?? '').slice(0, 120), num(c.query.get('lat')), num(c.query.get('lon'))), 200, { 'Cache-Control': 'private, max-age=300' });
});
router.get('/geocode/reverse', async (c) => {
  rateLimit(clientKey(c, 'geocode'), config.limits.geocodePerMinute, config.limits.geocodePerMinute);
  const lat = Number(c.query.get('lat')), lon = Number(c.query.get('lon'));
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw ApiError.validation('Coordenadas inválidas.');
  return json(await reversePlace(lat, lon), 200, { 'Cache-Control': 'private, max-age=300' });
});
router.post('/contributions', async (c) => {
  rateLimit(clientKey(c, 'contrib'), config.limits.contributionsPerHour, config.limits.contributionsPerHour / 60);
  needDb();
  if (typeof c.body?.website === 'string' && c.body.website) throw ApiError.validation('Envio recusado.'); // armadilha anti-robô
  const p = c.body?.point;
  const region = p && Number.isFinite(Number(p.lat)) ? await extentContaining(Number(p.lat), Number(p.lon)) : null;
  inc('contributions');
  return json(await submitContribution(c.body, region?.id ?? null), 201);
});
router.get('/contributions/:protocol', async (c) => { rateLimit(clientKey(c, 'protocol'), 20, 20); return contributionStatus(c.params.protocol); });
adminRoutes(router);

/** Converte a requisição Web em contexto, aplica autenticação administrativa e serializa erros. */
export async function handle(req: Request, path: string, ip: string, search?: URLSearchParams): Promise<Response> {
  const requestId = newRequestId();
  try {
    const query = search ?? new URL(req.url).searchParams;
    const m = router.match(req.method, path);
    if (m === null) throw ApiError.notFound('Recurso');
    if (m === 'METHOD') return json({ code: 'METHOD_NOT_ALLOWED', message: 'Método não permitido.', requestId }, 405);
    let body: any = null;
    if (req.method === 'POST' || req.method === 'PATCH') {
      const text = await req.text();
      if (text.length > 4_400_000) throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Arquivo grande demais (limite de 4,4 MB por envio).');
      if (text) { try { body = JSON.parse(text); } catch { throw ApiError.validation('JSON inválido.'); } }
    }
    const auth = req.headers.get('authorization');
    const token = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : undefined;
    const ctx: Ctx = { method: req.method, path, params: m.params, query, headers: req.headers, body, ip, requestId, token };
    if (m.route.admin) {
      needDb();
      const admin = await resolve(token);
      if (!admin) throw ApiError.unauthorized();
      ctx.admin = admin;
    }
    const out = await m.route.handler(ctx);
    const res = out instanceof Response ? out : json(out ?? { ok: true });
    res.headers.set('X-Request-Id', requestId);
    if (m.route.admin || path.startsWith('/admin')) res.headers.set('Cache-Control', 'no-store');
    return res;
  } catch (e) {
    return errorResponse(e, requestId);
  }
}

export { flushUsage };
