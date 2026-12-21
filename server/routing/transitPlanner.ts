import { config } from '../core/config.js';
import { haversine, lengthMeters, round6 } from '../core/geo.js';
import type { Ride } from '../cost/fares.js';
import type { JourneyLeg } from '../core/types.js';
import { Raptor, type Access, type Itinerary } from './raptor.js';
import type { TransitNetwork } from './network.js';
import { runtime } from './runtime.js';
import type { Tree, WalkGraph } from './walkGraph.js';
import { addSeconds } from '../core/time.js';

export interface Plan { legs: JourneyLeg[]; rides: Ride[]; departure: string; arrival: string; walkMeters: number; waitSeconds: number; transfers: number;
  distanceMeters: number; routeIds: string[]; warnings: string[]; dataVersion: string }
export interface PlanResult { plans: Plan[]; unavailableReason: string | null }
export interface ExternalAccess { stop: number; seconds: number; meters: number; mode: string; geometry: number[][] }

const T = config.transit;

function walkCtx(g: WalkGraph, lat: number, lon: number, wheelchair: boolean) {
  const node = g.nearestNode(lat, lon, 400);
  if (node < 0) return null;
  const snap = haversine(lat, lon, g.lat(node), g.lon(node));
  return { node, snap, tree: g.shortestPaths([node], [snap], T.maxWalkMeters, wheelchair) };
}

function accessList(net: TransitNetwork, tree: Tree): Access[] {
  const out: Access[] = [], s = net.f.stops;
  for (let i = 0; i < net.stopCount; i++) {
    const nd = s.walkNode[i];
    if (nd < 0) continue;
    const m = tree.dist[nd] + s.snap[i];
    if (m <= T.maxWalkMeters) out.push({ stop: i, seconds: Math.round(m / T.walkSpeedMps), meters: Math.round(m) });
  }
  return out;
}

/** Planejamento: acesso/egresso pela rede pedonal OSM, RAPTOR no GTFS e geometria real das etapas. */
export function planTransit(oLat: number, oLon: number, dLat: number, dLon: number, when: string, wheelchair: boolean, external?: ExternalAccess[]): PlanResult {
  const { net, walk: g } = runtime();
  if (!net) return { plans: [], unavailableReason: 'Nenhuma rede de transporte coletivo carregada.' };
  if (!g) return { plans: [], unavailableReason: 'Rede de caminhada indisponível para acesso aos pontos.' };
  const date = when.slice(0, 10);
  if (!net.coversDate(date))
    return { plans: [], unavailableReason: `O calendário do GTFS carregado (${net.label}, vigente até ${net.f.calendarEnd}) não cobre ${date}. É preciso publicar uma versão mais recente da fonte oficial.` };
  const o = walkCtx(g, oLat, oLon, wheelchair), d = walkCtx(g, dLat, dLon, wheelchair);
  if (!o || !d) return { plans: [], unavailableReason: 'Origem ou destino a mais de 400 m da rede de caminhada mapeada.' };
  const access = accessList(net, o.tree), egress = accessList(net, d.tree);
  const ext = new Map<number, ExternalAccess>();
  for (const e of external ?? []) { ext.set(e.stop, e); access.push({ stop: e.stop, seconds: e.seconds, meters: e.meters }); }
  if (!access.length) return { plans: [], unavailableReason: `Nenhum ponto com dados a até ${T.maxWalkMeters} m de caminhada da origem.` };
  if (!egress.length) return { plans: [], unavailableReason: `Nenhum ponto com dados a até ${T.maxWalkMeters} m de caminhada do destino.` };
  const today = net.activeServices(date);
  const prevDate = new Date(Date.parse(date + 'T12:00:00Z') - 86400000).toISOString().slice(0, 10);
  const yesterday = net.activeServices(prevDate);
  const dep0 = Number(when.slice(11, 13)) * 3600 + Number(when.slice(14, 16)) * 60;
  const raptor = new Raptor(net, T.maxTransfers);
  const found = new Map<string, Itinerary>();
  for (let off = 0; off <= T.searchWindowMinutes * 60 && found.size < 12; off += 900) {
    for (const it of raptor.route(dep0 + off, today, yesterday, access, egress, dep0 + 5 * 3600)) {
      const sig = it.steps.filter((s) => s.kind === 'RIDE').map((s) => `${s.pattern}:${s.trip}:${s.dayShift}`).join(';');
      const prev = found.get(sig);
      if (!prev || it.arrival < prev.arrival) found.set(sig, it);
    }
  }
  const byRoutes = new Map<string, Itinerary>();
  for (const it of found.values()) {
    const key = it.steps.filter((s) => s.kind === 'RIDE').map((s) => net.f.routes[net.f.patterns[s.pattern].route].id).join('>') + (ext.has(it.accessStop) ? '|ext' : '');
    const prev = byRoutes.get(key);
    if (!prev || it.arrival < prev.arrival) byRoutes.set(key, it);
  }
  const list = [...byRoutes.values()].sort((a, b) => a.arrival - b.arrival || a.rides - b.rides).slice(0, 5);
  if (!list.length) return { plans: [], unavailableReason: `Nenhuma viagem encontrada nas próximas ${T.searchWindowMinutes / 60} horas com os dados disponíveis.` };
  return { plans: list.map((it) => build(net, g, o.tree, d.tree, it, date, ext.get(it.accessStop), oLat, oLon, dLat, dLon, wheelchair)), unavailableReason: null };
}

function build(net: TransitNetwork, g: WalkGraph, to: Tree, td: Tree, it: Itinerary, date: string, ext: ExternalAccess | undefined,
  oLat: number, oLon: number, dLat: number, dLon: number, wheelchair: boolean): Plan {
  const f = net.f, S = f.stops;
  const midnight = date + 'T00:00:00';
  const at = (sec: number) => addSeconds(midnight, sec);
  const legs: JourneyLeg[] = [], rides: Ride[] = [], routeIds: string[] = [], warnings: string[] = [];
  let seq = 0, walkMeters = 0, wait = 0, dist = 0;
  const first = it.accessStop;
  const firstRide = it.steps.find((s) => s.kind === 'RIDE')!;
  const accSec = ext ? ext.seconds : it.accessSeconds;
  const t = firstRide.departure - accSec;
  if (ext) {
    legs.push({ sequence: seq++, mode: ext.mode, from: [oLon, oLat], to: [S.lon[first], S.lat[first]], fromName: 'Origem', toName: S.name[first], distanceMeters: ext.meters,
      durationSeconds: ext.seconds, departure: at(t), arrival: at(t + ext.seconds), route: null, stopIds: null, waitSeconds: null, estimatedCost: null,
      geometry: ext.geometry, source: 'openrouteservice', status: 'OK', notes: ['Inclui margem de 5 minutos para embarque no veículo.'] });
    dist += ext.meters;
  } else {
    const nd = S.walkNode[first];
    const geom = [[round6(oLon), round6(oLat)], ...g.pathTo(to, nd), [S.lon[first], S.lat[first]]];
    legs.push({ sequence: seq++, mode: 'WALK', from: [oLon, oLat], to: [S.lon[first], S.lat[first]], fromName: 'Origem', toName: S.name[first], distanceMeters: it.accessMeters,
      durationSeconds: it.accessSeconds, departure: at(t), arrival: at(t + it.accessSeconds), route: null, stopIds: null, waitSeconds: null, estimatedCost: 0,
      geometry: geom, source: 'OpenStreetMap (rede pedonal)', status: 'OK', notes: !wheelchair && g.stepsOnPath(to, nd) ? ['O caminho inclui escadas mapeadas.'] : [] });
    walkMeters += it.accessMeters; dist += it.accessMeters;
  }
  let clock = t + accSec;
  for (const s of it.steps) {
    if (s.kind === 'RIDE') {
      const P = f.patterns[s.pattern], R = f.routes[P.route];
      const w = Math.max(0, s.departure - clock);
      wait += w;
      const geom = cutShape(net, s.pattern, s.boardPos, s.alightPos);
      const meters = Math.round(lengthMeters(geom));
      const rail = R.type === 1 || R.type === 2 || R.type === 12;
      const byFrequency = R.network !== 'ARTESP' && /@[0-9]+$/.test(P.tripId[s.trip]);
      const notes = [byFrequency ? 'Partida aproximada pelo intervalo publicado pela SPTrans.' : 'Horário programado (GTFS); não é posição em tempo real.'];
      if (s.dayShift) notes.push('Viagem iniciada no dia de serviço anterior.');
      legs.push({ sequence: seq, mode: rail ? 'RAIL' : 'BUS', from: [S.lon[s.fromStop], S.lat[s.fromStop]], to: [S.lon[s.toStop], S.lat[s.toStop]],
        fromName: S.name[s.fromStop], toName: S.name[s.toStop], distanceMeters: meters, durationSeconds: s.arrival - s.departure, departure: at(s.departure),
        arrival: at(s.arrival), waitSeconds: w, estimatedCost: null, geometry: geom, source: `GTFS ${net.label}`, status: 'OK', notes,
        route: { id: R.id, shortName: R.short, longName: R.long, network: R.network, type: R.type, color: R.color, headsign: P.headsign, tripId: P.tripId[s.trip],
          stopsCount: s.alightPos - s.boardPos, scheduled: !byFrequency },
        stopIds: P.stops.slice(s.boardPos, s.alightPos + 1).map((x) => S.id[x]) });
      rides.push({ legSequence: seq, network: R.network, routeId: R.id, routeLabel: R.short || R.id, railLine: rail ? R.id.match(/L?(\d+)/)?.[1] ?? null : null, boardSecondsOfDay: s.departure, gtfsFare: R.fare });
      routeIds.push(R.id);
      seq++; dist += meters; clock = s.arrival;
    } else {
      const a = s.fromStop, b = s.toStop;
      const geom: number[][] = [[S.lon[a], S.lat[a]]];
      if (S.walkNode[a] >= 0 && S.walkNode[b] >= 0) {
        const tr = g.shortestPaths([S.walkNode[a]], [0], T.transferRadiusMeters * 2, wheelchair);
        if (Number.isFinite(tr.dist[S.walkNode[b]])) geom.push(...g.pathTo(tr, S.walkNode[b]));
      }
      geom.push([S.lon[b], S.lat[b]]);
      const sec = s.arrival - s.departure;
      legs.push({ sequence: seq++, mode: 'WALK', from: [S.lon[a], S.lat[a]], to: [S.lon[b], S.lat[b]], fromName: S.name[a], toName: S.name[b], distanceMeters: s.meters,
        durationSeconds: sec, departure: at(clock), arrival: at(clock + sec), route: null, stopIds: null, waitSeconds: null, estimatedCost: 0, geometry: geom,
        source: 'OpenStreetMap (rede pedonal)', status: 'OK', notes: ['Caminhada de conexão entre pontos.'] });
      walkMeters += s.meters; dist += s.meters; clock += sec;
    }
  }
  const last = it.egressStop;
  const eg = g.pathTo(td, S.walkNode[last]).reverse();
  eg.unshift([S.lon[last], S.lat[last]]);
  eg.push([round6(dLon), round6(dLat)]);
  legs.push({ sequence: seq, mode: 'WALK', from: [S.lon[last], S.lat[last]], to: [dLon, dLat], fromName: S.name[last], toName: 'Destino', distanceMeters: it.egressMeters,
    durationSeconds: it.egressSeconds, departure: at(clock), arrival: at(clock + it.egressSeconds), route: null, stopIds: null, waitSeconds: null, estimatedCost: 0,
    geometry: eg, source: 'OpenStreetMap (rede pedonal)', status: 'OK', notes: [] });
  walkMeters += it.egressMeters; dist += it.egressMeters;
  if (wheelchair) warnings.push('O GTFS não informa acessibilidade de veículos e pontos; confirme com a operadora.');
  return { legs, rides, departure: at(t), arrival: at(clock + it.egressSeconds), walkMeters, waitSeconds: wait, transfers: Math.max(0, it.rides - 1),
    distanceMeters: dist, routeIds, warnings, dataVersion: net.label };
}

/** Recorta o traçado entre embarque e desembarque; sem traçado, liga os pontos em sequência. */
export function cutShape(net: TransitNetwork, p: number, boardPos: number, alightPos: number): number[][] {
  const P = net.f.patterns[p], S = net.f.stops;
  const sh = P.shape >= 0 ? net.f.shapes[P.shape] : null;
  if (!sh || sh.length < 4) return P.stops.slice(boardPos, alightPos + 1).map((s) => [S.lon[s], S.lat[s]]);
  const nPts = sh.length / 2;
  let idx = 0, startIdx = 0, endIdx = nPts - 1;
  for (let pos = 0; pos <= alightPos; pos++) {
    const s = P.stops[pos];
    let best = idx, bd = Infinity;
    const limit = Math.min(nPts, idx + 2000);
    for (let i = idx; i < limit; i++) {
      const dd = haversine(S.lat[s], S.lon[s], sh[2 * i + 1], sh[2 * i]);
      if (dd < bd) { bd = dd; best = i; }
    }
    idx = best;
    if (pos === boardPos) startIdx = best;
    if (pos === alightPos) endIdx = best;
  }
  const out: number[][] = [[S.lon[P.stops[boardPos]], S.lat[P.stops[boardPos]]]];
  for (let i = startIdx; i <= endIdx; i++) out.push([sh[2 * i], sh[2 * i + 1]]);
  out.push([S.lon[P.stops[alightPos]], S.lat[P.stops[alightPos]]]);
  return out;
}
