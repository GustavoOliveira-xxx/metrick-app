package br.com.ck.metrick.transit;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.BitSet;
import java.util.Collections;
import java.util.List;

/**
 * RAPTOR (Delling, Pajor e Werneck, 2012) para partida em horário fixo. Cada rodada k acrescenta um embarque.
 * Considera viagens do dia de serviço anterior com horários acima de 24h. Devolve o conjunto de Pareto
 * (horário de chegada × número de embarques).
 */
public final class Raptor {
    private static final int INF = Integer.MAX_VALUE / 4;
    public static final int DAY = 86_400;

    public record Access(int stop, int seconds, int meters) {}

    /** Etapa reconstruída. Para RIDE, posições no padrão e índice da viagem. */
    public record Step(String kind, int fromStop, int toStop, int pattern, int trip, int dayShift, int boardPos, int alightPos,
                       int departure, int arrival, int meters) {}

    public record Itinerary(int departure, int arrival, int rides, List<Step> steps, int accessStop, int egressStop,
                            int accessSeconds, int egressSeconds, int accessMeters, int egressMeters) {}

    private final TransitNetwork net;
    private final int maxRides;

    public Raptor(TransitNetwork net, int maxTransfers) {
        this.net = net;
        this.maxRides = maxTransfers + 1;
    }

    private static final byte NONE = 0, ACCESS = 1, RIDE = 2, WALK = 3;

    /**
     * @param departure segundos desde a meia-noite do dia de serviço "today"
     * @param todayActive serviços ativos hoje; yesterdayActive serviços ativos ontem (viagens > 24h)
     */
    public List<Itinerary> route(int departure, boolean[] todayActive, boolean[] yesterdayActive, List<Access> access,
                                 List<Access> egress, int maxArrival) {
        int n = net.stopCount, K = maxRides + 1;
        int[][] tau = new int[K][n];
        for (int[] row : tau) Arrays.fill(row, INF);
        int[] best = new int[n];
        Arrays.fill(best, INF);
        byte[][] kind = new byte[K][n];
        int[][] lPattern = new int[K][n], lTrip = new int[K][n], lShift = new int[K][n], lBoardPos = new int[K][n], lAlightPos = new int[K][n],
                lFrom = new int[K][n], lMeters = new int[K][n];
        int[] egressSec = new int[n], egressMeters = new int[n];
        Arrays.fill(egressSec, -1);
        for (Access e : egress) {
            if (egressSec[e.stop()] < 0 || e.seconds() < egressSec[e.stop()]) { egressSec[e.stop()] = e.seconds(); egressMeters[e.stop()] = e.meters(); }
        }
        BitSet marked = new BitSet(n);
        for (Access a : access) {
            int t = departure + a.seconds();
            if (t < tau[0][a.stop()]) {
                tau[0][a.stop()] = t;
                best[a.stop()] = t;
                kind[0][a.stop()] = ACCESS;
                lMeters[0][a.stop()] = a.meters();
                marked.set(a.stop());
            }
        }
        int targetBest = maxArrival;
        List<Itinerary> results = new ArrayList<>();
        int[] patternFrom = new int[net.patternCount];
        for (int k = 1; k < K; k++) {
            Arrays.fill(patternFrom, Integer.MAX_VALUE);
            boolean any = false;
            for (int s = marked.nextSetBit(0); s >= 0; s = marked.nextSetBit(s + 1)) {
                int[] sp = net.stopPatterns[s];
                for (int i = 0; i < sp.length; i += 2) {
                    int p = sp[i], pos = sp[i + 1];
                    if (pos < patternFrom[p]) { patternFrom[p] = pos; any = true; }
                }
            }
            marked.clear();
            if (!any) break;
            int[] prev = tau[k - 1], cur = tau[k];
            System.arraycopy(prev, 0, cur, 0, n);
            for (int p = 0; p < net.patternCount; p++) {
                if (patternFrom[p] == Integer.MAX_VALUE) continue;
                int[] stops = net.patternStops[p], arr = net.patternArr[p], dep = net.patternDep[p];
                int trip = -1, shift = 0, boardPos = -1, base = 0;
                for (int pos = patternFrom[p]; pos < stops.length; pos++) {
                    int s = stops[pos];
                    if (trip >= 0) {
                        int at = base + arr[pos];
                        if (at < Math.min(best[s], targetBest)) {
                            cur[s] = at;
                            best[s] = at;
                            kind[k][s] = RIDE;
                            lPattern[k][s] = p; lTrip[k][s] = trip; lShift[k][s] = shift; lBoardPos[k][s] = boardPos; lAlightPos[k][s] = pos;
                            marked.set(s);
                        }
                    }
                    if (prev[s] < INF && (trip < 0 || prev[s] <= base + dep[pos])) {
                        // embarque mais cedo possível (hoje ou viagem de ontem que passa de 24h)
                        long found = earliestTrip(p, pos, prev[s], todayActive, yesterdayActive);
                        if (found >= 0) {
                            int ft = (int) (found >> 1), fshift = (found & 1) == 1 ? -DAY : 0;
                            int fbase = net.tripDeparture[p][ft] + fshift;
                            if (trip < 0 || fbase < base) {
                                trip = ft; shift = fshift; base = fbase; boardPos = pos;
                            }
                        }
                    }
                }
            }
            // caminhadas de transferência
            BitSet rideMarked = (BitSet) marked.clone();
            for (int s = rideMarked.nextSetBit(0); s >= 0; s = rideMarked.nextSetBit(s + 1)) {
                int[] to = net.transferTo[s], sec = net.transferSeconds[s], met = net.transferMeters[s];
                for (int i = 0; i < to.length; i++) {
                    int t = cur[s] + sec[i];
                    int v = to[i];
                    if (t < Math.min(best[v], targetBest)) {
                        cur[v] = t;
                        best[v] = t;
                        kind[k][v] = WALK;
                        lFrom[k][v] = s;
                        lMeters[k][v] = met[i];
                        marked.set(v);
                    }
                }
            }
            // destino
            int bestStop = -1, bestArr = INF;
            for (int s = 0; s < n; s++) {
                if (egressSec[s] >= 0 && cur[s] < INF && kind[k][s] != NONE) {
                    int a = cur[s] + egressSec[s];
                    if (a < bestArr) { bestArr = a; bestStop = s; }
                }
            }
            if (bestStop >= 0 && bestArr < targetBest) {
                targetBest = bestArr;
                Itinerary it = reconstruct(k, bestStop, kind, tau, lPattern, lTrip, lShift, lBoardPos, lAlightPos, lFrom, lMeters, egressSec[bestStop], egressMeters[bestStop], access);
                if (it != null) results.add(it);
            }
        }
        return results;
    }

    /** Codifica (índice da viagem << 1) | (1 se dia anterior). -1 se nenhuma. */
    private long earliestTrip(int p, int pos, int readyAt, boolean[] today, boolean[] yesterday) {
        int[] deps = net.tripDeparture[p], svc = net.tripService[p];
        int off = net.patternDep[p][pos];
        long bestCode = -1;
        int bestTime = INF;
        // hoje
        int i = lowerBound(deps, readyAt - off);
        for (; i < deps.length; i++) {
            if (today[svc[i]]) { int t = deps[i] + off; if (t < bestTime) { bestTime = t; bestCode = ((long) i) << 1; } break; }
        }
        // ontem (horários >= 24h)
        int j = lowerBound(deps, readyAt + DAY - off);
        for (; j < deps.length; j++) {
            if (yesterday[svc[j]]) { int t = deps[j] + off - DAY; if (t < bestTime) { bestTime = t; bestCode = (((long) j) << 1) | 1; } break; }
        }
        return bestCode;
    }

    private static int lowerBound(int[] a, int key) {
        int lo = 0, hi = a.length;
        while (lo < hi) {
            int mid = (lo + hi) >>> 1;
            if (a[mid] < key) lo = mid + 1; else hi = mid;
        }
        return lo;
    }

    private Itinerary reconstruct(int kEnd, int stop, byte[][] kind, int[][] tau, int[][] lPattern, int[][] lTrip, int[][] lShift,
                                  int[][] lBoardPos, int[][] lAlightPos, int[][] lFrom, int[][] lMeters, int egressSec, int egressMeters,
                                  List<Access> access) {
        List<Step> steps = new ArrayList<>();
        int k = kEnd, s = stop, rides = 0, guard = 0;
        int accessStop = -1;
        while (guard++ < 100) {
            byte kd = kind[k][s];
            if (kd == WALK) {
                int from = lFrom[k][s];
                steps.add(new Step("WALK", from, s, -1, -1, 0, -1, -1, tau[k][from], tau[k][s], lMeters[k][s]));
                s = from;
            } else if (kd == RIDE) {
                int p = lPattern[k][s], trip = lTrip[k][s], shift = lShift[k][s], bp = lBoardPos[k][s], ap = lAlightPos[k][s];
                int base = net.tripDeparture[p][trip] + shift;
                int boardStop = net.patternStops[p][bp];
                steps.add(new Step("RIDE", boardStop, s, p, trip, shift, bp, ap, base + net.patternDep[p][bp], base + net.patternArr[p][ap], 0));
                rides++;
                s = boardStop;
                k--;
            } else if (kd == ACCESS) {
                accessStop = s;
                break;
            } else {
                // rótulo herdado de rodada anterior (sem melhoria nesta rodada)
                if (k == 0) return null;
                k--;
            }
        }
        if (accessStop < 0 || rides == 0) return null;
        Collections.reverse(steps);
        int accSec = 0, accMet = 0;
        for (Access a : access) if (a.stop() == accessStop) { accSec = a.seconds(); accMet = a.meters(); break; }
        // horário de saída: o mais tarde possível para o primeiro embarque
        int firstBoard = steps.stream().filter(x -> x.kind().equals("RIDE")).findFirst().map(Step::departure).orElse(tau[0][accessStop]);
        int departure = firstBoard - accSec;
        int arrival = steps.get(steps.size() - 1).arrival() + egressSec;
        return new Itinerary(departure, arrival, rides, steps, accessStop, stop, accSec, egressSec, accMet, egressMeters);
    }
}
