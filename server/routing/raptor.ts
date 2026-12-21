import type { TransitNetwork } from './network.js';

/**
 * RAPTOR (Delling, Pajor e Werneck, 2012) para partida em horário fixo. Cada rodada acrescenta um embarque; considera
 * viagens do dia de serviço anterior com horários acima de 24h. Devolve o conjunto de Pareto (chegada × embarques).
 */
export const DAY = 86400;
const INF = 1e9;
const NONE = 0, ACCESS = 1, RIDE = 2, WALK = 3;

export interface Access { stop: number; seconds: number; meters: number }
export interface Step { kind: 'RIDE' | 'WALK'; fromStop: number; toStop: number; pattern: number; trip: number; dayShift: number; boardPos: number;
  alightPos: number; departure: number; arrival: number; meters: number }
export interface Itinerary { departure: number; arrival: number; rides: number; steps: Step[]; accessStop: number; egressStop: number;
  accessSeconds: number; egressSeconds: number; accessMeters: number; egressMeters: number }

export class Raptor {
  private maxRides: number;
  constructor(private net: TransitNetwork, maxTransfers: number) { this.maxRides = maxTransfers + 1; }

  route(departure: number, today: boolean[], yesterday: boolean[], access: Access[], egress: Access[], maxArrival: number): Itinerary[] {
    const net = this.net, f = net.f, n = net.stopCount, K = this.maxRides + 1;
    const tau = Array.from({ length: K }, () => new Int32Array(n).fill(INF));
    const best = new Int32Array(n).fill(INF);
    const kind = Array.from({ length: K }, () => new Uint8Array(n));
    const mk = () => Array.from({ length: K }, () => new Int32Array(n));
    const lPattern = mk(), lTrip = mk(), lShift = mk(), lBoard = mk(), lAlight = mk(), lFrom = mk(), lMeters = mk();
    const egressSec = new Int32Array(n).fill(-1), egressMet = new Int32Array(n);
    for (const e of egress) if (egressSec[e.stop] < 0 || e.seconds < egressSec[e.stop]) { egressSec[e.stop] = e.seconds; egressMet[e.stop] = e.meters; }
    let marked = new Uint8Array(n);
    for (const a of access) {
      const t = departure + a.seconds;
      if (t < tau[0][a.stop]) { tau[0][a.stop] = t; best[a.stop] = t; kind[0][a.stop] = ACCESS; lMeters[0][a.stop] = a.meters; marked[a.stop] = 1; }
    }
    let target = maxArrival;
    const results: Itinerary[] = [];
    const patternFrom = new Int32Array(net.patternCount);
    for (let k = 1; k < K; k++) {
      patternFrom.fill(INF);
      let any = false;
      for (let s = 0; s < n; s++) {
        if (!marked[s]) continue;
        const sp = net.stopPatterns[s];
        for (let i = 0; i < sp.length; i += 2) if (sp[i + 1] < patternFrom[sp[i]]) { patternFrom[sp[i]] = sp[i + 1]; any = true; }
      }
      marked = new Uint8Array(n);
      if (!any) break;
      const prev = tau[k - 1], cur = tau[k];
      cur.set(prev);
      for (let p = 0; p < net.patternCount; p++) {
        if (patternFrom[p] === INF) continue;
        const P = f.patterns[p], stops = P.stops, arr = P.arr, dep = P.dep;
        let trip = -1, shift = 0, boardPos = -1, base = 0;
        for (let pos = patternFrom[p]; pos < stops.length; pos++) {
          const s = stops[pos];
          if (trip >= 0) {
            const at = base + arr[pos];
            if (at < Math.min(best[s], target)) {
              cur[s] = at; best[s] = at; kind[k][s] = RIDE;
              lPattern[k][s] = p; lTrip[k][s] = trip; lShift[k][s] = shift; lBoard[k][s] = boardPos; lAlight[k][s] = pos;
              marked[s] = 1;
            }
          }
          if (prev[s] < INF && (trip < 0 || prev[s] <= base + dep[pos])) {
            const found = this.earliestTrip(p, pos, prev[s], today, yesterday);
            if (found) {
              const fbase = P.tripDep[found.trip] + found.shift;
              if (trip < 0 || fbase < base) { trip = found.trip; shift = found.shift; base = fbase; boardPos = pos; }
            }
          }
        }
      }
      const rideMarked = marked.slice();
      for (let s = 0; s < n; s++) {
        if (!rideMarked[s]) continue;
        const tr = f.stops.transfers[s];
        for (let i = 0; i < tr.length; i += 3) {
          const v = tr[i], t = cur[s] + tr[i + 1];
          if (t < Math.min(best[v], target)) { cur[v] = t; best[v] = t; kind[k][v] = WALK; lFrom[k][v] = s; lMeters[k][v] = tr[i + 2]; marked[v] = 1; }
        }
      }
      let bestStop = -1, bestArr = INF;
      for (let s = 0; s < n; s++) {
        if (egressSec[s] >= 0 && cur[s] < INF && kind[k][s] !== NONE) {
          const a = cur[s] + egressSec[s];
          if (a < bestArr) { bestArr = a; bestStop = s; }
        }
      }
      if (bestStop >= 0 && bestArr < target) {
        target = bestArr;
        const it = this.reconstruct(k, bestStop, kind, tau, lPattern, lTrip, lShift, lBoard, lAlight, lFrom, lMeters, egressSec[bestStop], egressMet[bestStop], access);
        if (it) results.push(it);
      }
    }
    return results;
  }

  private earliestTrip(p: number, pos: number, readyAt: number, today: boolean[], yesterday: boolean[]): { trip: number; shift: number } | null {
    const P = this.net.f.patterns[p], deps = P.tripDep, svc = P.tripSvc, off = P.dep[pos];
    let best: { trip: number; shift: number } | null = null, bestTime = INF;
    for (let i = lowerBound(deps, readyAt - off); i < deps.length; i++) {
      if (svc[i] >= 0 && today[svc[i]]) { const t = deps[i] + off; if (t < bestTime) { bestTime = t; best = { trip: i, shift: 0 }; } break; }
    }
    for (let j = lowerBound(deps, readyAt + DAY - off); j < deps.length; j++) {
      if (svc[j] >= 0 && yesterday[svc[j]]) { const t = deps[j] + off - DAY; if (t < bestTime) { bestTime = t; best = { trip: j, shift: -DAY }; } break; }
    }
    return best;
  }

  private reconstruct(kEnd: number, stop: number, kind: Uint8Array[], tau: Int32Array[], lPattern: Int32Array[], lTrip: Int32Array[], lShift: Int32Array[],
    lBoard: Int32Array[], lAlight: Int32Array[], lFrom: Int32Array[], lMeters: Int32Array[], egressSec: number, egressMet: number, access: Access[]): Itinerary | null {
    const f = this.net.f;
    const steps: Step[] = [];
    let k = kEnd, s = stop, rides = 0, guard = 0, accessStop = -1;
    while (guard++ < 100) {
      const kd = kind[k][s];
      if (kd === WALK) {
        const from = lFrom[k][s];
        steps.push({ kind: 'WALK', fromStop: from, toStop: s, pattern: -1, trip: -1, dayShift: 0, boardPos: -1, alightPos: -1, departure: tau[k][from], arrival: tau[k][s], meters: lMeters[k][s] });
        s = from;
      } else if (kd === RIDE) {
        const p = lPattern[k][s], trip = lTrip[k][s], shift = lShift[k][s], bp = lBoard[k][s], ap = lAlight[k][s];
        const P = f.patterns[p], base = P.tripDep[trip] + shift, boardStop = P.stops[bp];
        steps.push({ kind: 'RIDE', fromStop: boardStop, toStop: s, pattern: p, trip, dayShift: shift, boardPos: bp, alightPos: ap, departure: base + P.dep[bp], arrival: base + P.arr[ap], meters: 0 });
        rides++; s = boardStop; k--;
      } else if (kd === ACCESS) { accessStop = s; break; }
      else { if (k === 0) return null; k--; }
    }
    if (accessStop < 0 || rides === 0) return null;
    steps.reverse();
    const acc = access.filter((a) => a.stop === accessStop).sort((a, b) => a.seconds - b.seconds)[0] ?? { seconds: 0, meters: 0 };
    const firstBoard = steps.find((x) => x.kind === 'RIDE')!.departure;
    return { departure: firstBoard - acc.seconds, arrival: steps[steps.length - 1].arrival + egressSec, rides, steps, accessStop, egressStop: stop,
      accessSeconds: acc.seconds, egressSeconds: egressSec, accessMeters: acc.meters, egressMeters: egressMet };
  }
}

function lowerBound(a: number[], key: number) {
  let lo = 0, hi = a.length;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (a[mid] < key) lo = mid + 1; else hi = mid; }
  return lo;
}
