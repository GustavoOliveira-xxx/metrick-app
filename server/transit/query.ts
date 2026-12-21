import { ApiError } from '../core/errors.js';
import { haversine } from '../core/geo.js';
import { nowLocal } from '../core/time.js';
import { integrationsFor, officialFaresFor } from '../cost/fares.js';
import { runtime } from '../routing/runtime.js';
import type { TransitNetwork } from '../routing/network.js';
import { activeNotices } from '../community/notices.js';

/** Consulta pública dos dados de transporte validados (rede GTFS carregada), com filtros e paginação. */
function net(): TransitNetwork {
  const n = runtime().net;
  if (!n) throw ApiError.unavailable('TRANSIT_DATA_UNAVAILABLE', 'Nenhuma rede de transporte coletivo carregada.');
  return n;
}
const hhmm = (sec: number) => { const s = ((sec % 86400) + 86400) % 86400; return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`; };
const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

let routeIndex: { at: string; agency: Map<string, string>; patternsByRoute: number[][]; stopsByRoute: Set<number>[] } | null = null;
function index(n: TransitNetwork) {
  const at = runtime().loadedAt ?? '';
  if (routeIndex?.at === at) return routeIndex;
  const patternsByRoute: number[][] = n.f.routes.map(() => []);
  const stopsByRoute: Set<number>[] = n.f.routes.map(() => new Set());
  n.f.patterns.forEach((p, i) => { patternsByRoute[p.route].push(i); p.stops.forEach((s) => stopsByRoute[p.route].add(s)); });
  return (routeIndex = { at, agency: new Map(n.f.agencies.map((a) => [a.id, a.name])), patternsByRoute, stopsByRoute });
}

function routeSummary(n: TransitNetwork, i: number) {
  const r = n.f.routes[i], ix = index(n);
  return { id: r.id, shortName: r.short, longName: r.long, network: r.network, routeType: r.type, color: r.color, textColor: r.textColor,
    agency: ix.agency.get(r.agency) ?? r.agency, servesPilot: r.servesPilot, gtfsFare: r.fare, stopCount: ix.stopsByRoute[i].size };
}

export function listRoutes(p: URLSearchParams) {
  const n = net();
  const text = norm(p.get('q') ?? '');
  const scope = p.get('scope') ?? 'pilot';
  const near = p.get('near')?.split(',').map(Number);
  const radius = Math.min(2000, Number(p.get('radius') ?? 500));
  const ix = index(n);
  let ids = n.f.routes.map((_, i) => i).filter((i) => scope === 'all' || n.f.routes[i].servesPilot);
  if (text) ids = ids.filter((i) => norm(`${n.f.routes[i].short} ${n.f.routes[i].long} ${n.f.routes[i].id}`).includes(text));
  if (near && near.length === 2 && near.every(Number.isFinite))
    ids = ids.filter((i) => [...ix.stopsByRoute[i]].some((s) => haversine(near[0], near[1], n.f.stops.lat[s], n.f.stops.lon[s]) <= radius));
  ids.sort((a, b) => n.f.routes[a].short.localeCompare(n.f.routes[b].short, 'pt-BR', { numeric: true }));
  const limit = Math.min(200, Math.max(1, Number(p.get('limit') ?? 50))), offset = Math.max(0, Number(p.get('offset') ?? 0));
  return { total: ids.length, offset, limit, dataVersion: n.label, calendarEnd: n.f.calendarEnd, items: ids.slice(offset, offset + limit).map((i) => routeSummary(n, i)) };
}

function shapeOf(n: TransitNetwork, pi: number) {
  const P = n.f.patterns[pi], S = n.f.stops;
  const sh = P.shape >= 0 ? n.f.shapes[P.shape] : null;
  if (sh && sh.length >= 4) { const out: number[][] = []; for (let i = 0; i < sh.length; i += 2) out.push([sh[i], sh[i + 1]]); return out; }
  return P.stops.map((s) => [S.lon[s], S.lat[s]]);
}

export async function routeDetail(id: string, p: URLSearchParams) {
  const n = net();
  const ri = n.f.routes.findIndex((r) => r.id === id);
  if (ri < 0) throw ApiError.notFound('Linha');
  const date = /^\d{4}-\d{2}-\d{2}$/.test(p.get('date') ?? '') ? p.get('date')! : nowLocal().slice(0, 10);
  const active = n.activeServices(date);
  const S = n.f.stops;
  const patterns = index(n).patternsByRoute[ri].map((pi) => {
    const P = n.f.patterns[pi];
    const deps = P.tripDep.map((d, t) => (active[P.tripSvc[t]] ? d : -1)).filter((d) => d >= 0).sort((a, b) => a - b);
    const total = P.arr[P.arr.length - 1];
    return { id: pi, direction: P.dir, headsign: P.headsign, stops: P.stops.map((s, pos) => ({ id: S.id[s], name: S.name[s], lat: S.lat[s], lon: S.lon[s],
        municipality: S.mun[s], offsetMinutes: Math.round(P.dep[pos] / 60) })),
      geometry: shapeOf(n, pi), tripsOnDate: deps.length, departures: deps.map(hhmm), scheduledMinutes: Math.round(total / 60),
      firstDeparture: deps.length ? hhmm(deps[0]) : null, lastDeparture: deps.length ? hhmm(deps[deps.length - 1]) : null };
  }).sort((a, b) => b.tripsOnDate - a.tripsOnDate);
  const [fares, integrations, notices] = await Promise.all([officialFaresFor(id, date), integrationsFor(id, date), activeNotices()]);
  const r = n.f.routes[ri];
  return { ...routeSummary(n, ri), date, calendarCovered: n.coversDate(date), dataVersion: n.label, source: n.f.source,
    fares: [...fares, ...(r.fare != null ? [{ amount: r.fare, paymentCondition: 'ANY', origin: 'GTFS', source: 'GTFS oficial (fare_attributes)', validFrom: null }] : [])],
    integrations, notices: notices.filter((x) => x.routeExternalIds.includes(id)), patterns,
    limitations: ['Horários programados do GTFS; sem posição em tempo real.', 'O calendário da fonte não informa feriados.',
      'Horários em pontos intermediários podem ser interpolados pela fonte.'] };
}

export function listStops(p: URLSearchParams) {
  const n = net(), S = n.f.stops;
  const bbox = p.get('bbox')?.split(',').map(Number);
  const near = p.get('near')?.split(',').map(Number);
  const radius = Math.min(3000, Number(p.get('radius') ?? 500));
  const text = norm(p.get('q') ?? '');
  let ids: number[] = [];
  for (let i = 0; i < n.stopCount; i++) {
    if (bbox?.length === 4 && !(S.lon[i] >= bbox[0] && S.lon[i] <= bbox[2] && S.lat[i] >= bbox[1] && S.lat[i] <= bbox[3])) continue;
    if (near?.length === 2 && haversine(near[0], near[1], S.lat[i], S.lon[i]) > radius) continue;
    if (text && !norm(S.name[i]).includes(text)) continue;
    if (!bbox && !near && !text) continue;
    ids.push(i);
  }
  if (near?.length === 2) ids.sort((a, b) => haversine(near[0], near[1], S.lat[a], S.lon[a]) - haversine(near[0], near[1], S.lat[b], S.lon[b]));
  const limit = Math.min(1000, Math.max(1, Number(p.get('limit') ?? 300))), offset = Math.max(0, Number(p.get('offset') ?? 0));
  const total = ids.length;
  ids = ids.slice(offset, offset + limit);
  return { total, offset, limit, dataVersion: n.label, items: ids.map((i) => ({ id: S.id[i], name: S.name[i], lat: S.lat[i], lon: S.lon[i], municipality: S.mun[i],
    routes: [...new Set(Array.from({ length: n.stopPatterns[i].length / 2 }, (_, k) => n.f.routes[n.f.patterns[n.stopPatterns[i][2 * k]].route].short))].sort() })) };
}

export async function stopDetail(id: string, p: URLSearchParams) {
  const n = net(), S = n.f.stops;
  const si = S.id.indexOf(id);
  if (si < 0) throw ApiError.notFound('Ponto');
  const at = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(p.get('at') ?? '') ? p.get('at')! : nowLocal();
  const date = at.slice(0, 10), t0 = Number(at.slice(11, 13)) * 3600 + Number(at.slice(14, 16)) * 60;
  const active = n.activeServices(date);
  const sp = n.stopPatterns[si];
  const deps: { route: string; routeName: string; headsign: string; time: string; sec: number }[] = [];
  for (let k = 0; k < sp.length; k += 2) {
    const P = n.f.patterns[sp[k]], pos = sp[k + 1];
    if (pos === P.stops.length - 1) continue;
    const r = n.f.routes[P.route];
    P.tripDep.forEach((d, t) => {
      if (!active[P.tripSvc[t]]) return;
      const sec = d + P.dep[pos];
      if (sec >= t0 && sec <= t0 + 3 * 3600) deps.push({ route: r.id, routeName: r.short, headsign: P.headsign, time: hhmm(sec), sec });
    });
  }
  deps.sort((a, b) => a.sec - b.sec);
  return { id, name: S.name[si], lat: S.lat[si], lon: S.lon[si], municipality: S.mun[si], at, calendarCovered: n.coversDate(date), dataVersion: n.label,
    departures: deps.slice(0, 40).map(({ sec, ...d }) => d), note: 'Horários programados (GTFS); podem ser interpolados pela fonte e não refletem atrasos.' };
}
