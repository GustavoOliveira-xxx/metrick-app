import { config } from '../core/config.js';
import { inc } from '../core/usage.js';

/**
 * Cliente do openrouteservice (HeiGIT). Chave somente no servidor; cotas do plano gratuito respeitadas com margem;
 * cache em memória; falhas viram indisponibilidade explícita, nunca resultados simulados.
 */
export type Profile = 'driving-car' | 'cycling-regular' | 'foot-walking' | 'wheelchair';
export interface OrsRoute { distanceMeters: number; durationSeconds: number; geometry: number[][]; hasTollways: boolean | null; tollwayMeters: number; profile: string }
export interface OrsPlace { label: string; name: string; lat: number; lon: number; layer: string; locality: string; source: string }

export class OrsUnavailable extends Error {
  constructor(public reason: string, message: string) { super(message); }
}

class Quota {
  day = new Date().toISOString().slice(0, 10);
  used = 0;
  recent: number[] = [];
  constructor(public perDay: number, public perMinute: number) {}
  take() {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== this.day) { this.day = today; this.used = 0; }
    const now = Date.now();
    this.recent = this.recent.filter((t) => now - t < 60000);
    if (this.used >= this.perDay * 0.95 || this.recent.length >= this.perMinute) return false;
    this.used++;
    this.recent.push(now);
    return true;
  }
}

const C = config.ors;
const quotas: Record<string, Quota> = {
  directions: new Quota(C.directionsPerDay, C.directionsPerMinute),
  matrix: new Quota(C.matrixPerDay, C.matrixPerMinute),
  geocode: new Quota(C.geocodePerDay, C.geocodePerMinute),
};

class Lru<V> {
  private m = new Map<string, { v: V; exp: number }>();
  constructor(private max: number, private ttlMs: number) {}
  get(k: string) {
    const e = this.m.get(k);
    if (!e) return undefined;
    if (e.exp < Date.now()) { this.m.delete(k); return undefined; }
    this.m.delete(k); this.m.set(k, e);
    return e.v;
  }
  set(k: string, v: V) {
    this.m.set(k, { v, exp: Date.now() + this.ttlMs });
    if (this.m.size > this.max) this.m.delete(this.m.keys().next().value!);
  }
}
const routeCache = new Lru<OrsRoute>(3000, 12 * 3600e3);
const geoCache = new Lru<OrsPlace[]>(3000, 24 * 3600e3);
const matrixCache = new Lru<number[][]>(300, 6 * 3600e3);

export const orsConfigured = () => !!C.apiKey;

export function orsQuotaStatus() {
  return { configured: orsConfigured(), ...Object.fromEntries(Object.entries(quotas).map(([k, q]) => [k, { usedToday: q.used, perDay: q.perDay, perMinute: q.perMinute }])) };
}

function acquire(kind: string) {
  if (!orsConfigured()) throw new OrsUnavailable('NOT_CONFIGURED', 'Serviço de rotas viárias não configurado (chave openrouteservice ausente).');
  if (!quotas[kind].take()) { inc('ors_quota_exhausted'); throw new OrsUnavailable('QUOTA', 'Limite gratuito do serviço de rotas atingido no momento. Tente novamente mais tarde.'); }
  inc('ors_' + kind);
}

const k5 = (v: number) => v.toFixed(5);

async function call(path: string, body?: unknown): Promise<any> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), C.timeoutMs);
  try {
    const r = await fetch(C.baseUrl.replace(/\/$/, '') + path, {
      method: body ? 'POST' : 'GET', signal: ctl.signal,
      headers: { Authorization: C.apiKey, 'User-Agent': 'MetriCK/1.0', Accept: 'application/json, application/geo+json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    if (r.ok) return JSON.parse(text);
    inc('ors_error');
    let detail = '';
    try { detail = JSON.parse(text)?.error?.message ?? ''; } catch { /* corpo não JSON */ }
    console.warn(`openrouteservice HTTP ${r.status} em ${path.split('?')[0]}: ${detail}`);
    if (r.status === 404 || (r.status === 400 && /route|point/i.test(detail))) throw new OrsUnavailable('NO_ROUTE', 'Não foi encontrada rota viária para este trajeto neste perfil.');
    if (r.status === 429) throw new OrsUnavailable('QUOTA', 'Limite do serviço de rotas atingido. Tente novamente mais tarde.');
    if (r.status === 401 || r.status === 403) throw new OrsUnavailable('AUTH', 'O serviço de rotas recusou a credencial configurada.');
    throw new OrsUnavailable('UPSTREAM', 'Serviço de rotas indisponível no momento.');
  } catch (e: any) {
    if (e instanceof OrsUnavailable) throw e;
    if (e?.name === 'AbortError') { inc('ors_timeout'); throw new OrsUnavailable('TIMEOUT', 'O serviço de rotas não respondeu a tempo.'); }
    inc('ors_error');
    throw new OrsUnavailable('UPSTREAM', 'Serviço de rotas indisponível no momento.');
  } finally {
    clearTimeout(timer);
  }
}

export async function directions(profile: Profile, fLat: number, fLon: number, tLat: number, tLon: number): Promise<OrsRoute> {
  const ck = `${profile}:${k5(fLat)},${k5(fLon)}:${k5(tLat)},${k5(tLon)}`;
  const hit = routeCache.get(ck);
  if (hit) return hit;
  acquire('directions');
  const body: any = { coordinates: [[fLon, fLat], [tLon, tLat]], instructions: false, units: 'm' };
  if (profile === 'driving-car') body.extra_info = ['tollways'];
  const res = await call(`/openrouteservice/v2/directions/${profile}/geojson`, body);
  const f = res?.features?.[0];
  if (!f) throw new OrsUnavailable('NO_ROUTE', 'Nenhuma rota encontrada para este perfil.');
  const tw = f.properties?.extras?.tollways;
  let toll: boolean | null = null, tollMeters = 0;
  if (tw) { toll = false; for (const s of tw.summary ?? []) if (s.value === 1) { toll = true; tollMeters += Math.round(s.distance); } }
  const r: OrsRoute = { distanceMeters: Math.round(f.properties.summary?.distance ?? 0), durationSeconds: Math.round(f.properties.summary?.duration ?? 0),
    geometry: f.geometry.coordinates.map((c: number[]) => [c[0], c[1]]), hasTollways: toll, tollwayMeters: tollMeters, profile };
  routeCache.set(ck, r);
  return r;
}

/** [durações s, distâncias m] da origem para cada destino [lat, lon]. */
export async function matrixFrom(profile: Profile, lat: number, lon: number, targets: number[][]): Promise<number[][]> {
  const ck = profile + ':' + k5(lat) + ',' + k5(lon) + ';' + targets.map((t) => k5(t[0]) + ',' + k5(t[1])).join(';');
  const hit = matrixCache.get(ck);
  if (hit) return hit;
  acquire('matrix');
  const res = await call(`/openrouteservice/v2/matrix/${profile}`, { locations: [[lon, lat], ...targets.map((t) => [t[1], t[0]])], sources: [0],
    destinations: targets.map((_, i) => i + 1), metrics: ['duration', 'distance'] });
  const out = [targets.map((_, i) => (res.durations?.[0]?.[i] == null ? -1 : Math.round(res.durations[0][i]))),
    targets.map((_, i) => (res.distances?.[0]?.[i] == null ? -1 : Math.round(res.distances[0][i])))];
  matrixCache.set(ck, out);
  return out;
}

async function geocode(pathQuery: string): Promise<OrsPlace[]> {
  const hit = geoCache.get(pathQuery);
  if (hit) return hit;
  acquire('geocode');
  const res = await call(pathQuery);
  const out: OrsPlace[] = (res.features ?? []).map((f: any) => ({ label: f.properties.label ?? '', name: f.properties.name ?? '', lat: f.geometry.coordinates[1],
    lon: f.geometry.coordinates[0], layer: f.properties.layer ?? '', locality: f.properties.locality ?? f.properties.county ?? '', source: 'openrouteservice' }));
  geoCache.set(pathQuery, out);
  return out;
}

export function autocomplete(text: string, bbox?: number[], focus?: number[]) {
  const p = new URLSearchParams({ text, size: '8', 'boundary.country': 'BR', layers: 'address,street,venue,neighbourhood,locality' });
  if (bbox) { p.set('boundary.rect.min_lon', String(bbox[0])); p.set('boundary.rect.min_lat', String(bbox[1])); p.set('boundary.rect.max_lon', String(bbox[2])); p.set('boundary.rect.max_lat', String(bbox[3])); }
  if (focus) { p.set('focus.point.lon', String(focus[0])); p.set('focus.point.lat', String(focus[1])); }
  return geocode('/pelias/v1/autocomplete?' + p.toString());
}

export function reverse(lat: number, lon: number) {
  return geocode(`/pelias/v1/reverse?point.lat=${lat}&point.lon=${lon}&size=1&layers=address,street,venue`);
}
