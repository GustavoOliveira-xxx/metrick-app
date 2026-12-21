package br.com.ck.metrick.journey;

import br.com.ck.metrick.common.Geo;
import br.com.ck.metrick.config.MetrickProperties;
import br.com.ck.metrick.cost.FareService;
import br.com.ck.metrick.transit.Raptor;
import br.com.ck.metrick.transit.RuntimeData;
import br.com.ck.metrick.transit.TransitNetwork;
import br.com.ck.metrick.walk.WalkGraph;
import org.springframework.stereotype.Component;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.*;

/**
 * Planejamento no transporte coletivo: acesso e egresso pela rede pedonal (OSM), RAPTOR sobre o GTFS ativo e
 * reconstrução das etapas com geometria real (caminhos a pé e traçados shapes.txt).
 */
@Component
public class TransitPlanner {
    private final RuntimeData runtime;
    private final MetrickProperties.Transit cfg;

    public TransitPlanner(RuntimeData runtime, MetrickProperties props) {
        this.runtime = runtime;
        this.cfg = props.transit();
    }

    public record Plan(List<Dto.JourneyLeg> legs, List<FareService.Ride> rides, LocalDateTime departure, LocalDateTime arrival, int walkMeters,
                       int waitSeconds, int transfers, int distanceMeters, List<String> routeIds, List<String> warnings, String signature,
                       String dataVersion) {}

    public record Result(List<Plan> plans, String unavailableReason, List<String> warnings) {}

    /** Acesso por meio externo (ex.: carro por aplicativo até um ponto), para combinações. */
    public record ExternalAccess(int stop, int seconds, int meters, String mode, List<double[]> geometry) {}

    public static final class Unavailable extends RuntimeException {
        public Unavailable(String m) { super(m); }
    }

    private record WalkCtx(WalkGraph g, int node, double snap, WalkGraph.Tree tree) {}

    private WalkCtx walkFrom(WalkGraph g, double lat, double lon, boolean wheelchair, double max) {
        int node = g.nearestNode(lat, lon, 400);
        if (node < 0) throw new Unavailable("O ponto informado está a mais de 400 m da rede de caminhada mapeada.");
        double snap = Geo.haversine(lat, lon, g.lat(node), g.lon(node));
        WalkGraph.Tree t = g.shortestPaths(new int[]{node}, new double[]{snap}, max, wheelchair);
        return new WalkCtx(g, node, snap, t);
    }

    private List<Raptor.Access> accessList(TransitNetwork net, WalkCtx w) {
        List<Raptor.Access> out = new ArrayList<>();
        for (int s = 0; s < net.stopCount; s++) {
            int nd = net.stopWalkNode[s];
            if (nd < 0 || !w.tree().reached(nd)) continue;
            double m = w.tree().dist[nd] + net.stopSnapMeters[s];
            if (m <= cfg.maxWalkMeters()) out.add(new Raptor.Access(s, (int) Math.round(m / cfg.walkSpeedMps()), (int) Math.round(m)));
        }
        return out;
    }

    public Result plan(double oLat, double oLon, double dLat, double dLon, LocalDateTime when, boolean wheelchair, List<ExternalAccess> external) {
        TransitNetwork net = runtime.transit();
        WalkGraph g = runtime.walk();
        if (net == null) return new Result(List.of(), "Nenhuma rede de transporte coletivo ativa.", List.of());
        if (g == null) return new Result(List.of(), "Rede de caminhada indisponível para acesso aos pontos.", List.of());
        LocalDate date = when.toLocalDate();
        if (!net.coversDate(date))
            return new Result(List.of(), "O calendário do GTFS ativo (" + net.versionLabel + ") não cobre " + date
                    + ". É preciso importar uma versão mais recente publicada pela operadora.", List.of());
        List<String> warnings = new ArrayList<>();
        WalkCtx o, d;
        try {
            o = walkFrom(g, oLat, oLon, wheelchair, cfg.maxWalkMeters());
            d = walkFrom(g, dLat, dLon, wheelchair, cfg.maxWalkMeters());
        } catch (Unavailable e) {
            return new Result(List.of(), e.getMessage(), List.of());
        }
        List<Raptor.Access> access = new ArrayList<>(accessList(net, o));
        List<Raptor.Access> egress = accessList(net, d);
        Map<Integer, ExternalAccess> ext = new HashMap<>();
        if (external != null) for (ExternalAccess e : external) {
            ext.put(e.stop(), e);
            access.add(new Raptor.Access(e.stop(), e.seconds(), e.meters()));
        }
        if (access.isEmpty()) return new Result(List.of(), "Nenhum ponto de ônibus com dados a até " + cfg.maxWalkMeters() + " m de caminhada da origem.", warnings);
        if (egress.isEmpty()) return new Result(List.of(), "Nenhum ponto de ônibus com dados a até " + cfg.maxWalkMeters() + " m de caminhada do destino.", warnings);

        boolean[] today = net.activeServices(date), yesterday = net.activeServices(date.minusDays(1));
        int dep0 = when.toLocalTime().toSecondOfDay();
        Raptor raptor = new Raptor(net, cfg.maxTransfers());
        Map<String, Raptor.Itinerary> found = new LinkedHashMap<>();
        int maxArrival = dep0 + 5 * 3600;
        for (int offset = 0; offset <= cfg.searchWindowMinutes() * 60 && found.size() < 12; offset += 15 * 60) {
            for (Raptor.Itinerary it : raptor.route(dep0 + offset, today, yesterday, access, egress, maxArrival)) {
                String sig = signature(it);
                Raptor.Itinerary prev = found.get(sig);
                if (prev == null || it.arrival() < prev.arrival()) found.put(sig, it);
            }
            if (offset == 0 && found.isEmpty() && dep0 + 3 * 3600 > Raptor.DAY) break;
        }
        // mantém viagens da mesma sequência de linhas apenas uma vez (a que chega primeiro)
        Map<String, Raptor.Itinerary> byRoutes = new LinkedHashMap<>();
        for (Raptor.Itinerary it : found.values()) {
            String key = routeSignature(net, it) + (ext.containsKey(it.accessStop()) ? "|ext" : "");
            Raptor.Itinerary prev = byRoutes.get(key);
            if (prev == null || it.arrival() < prev.arrival()) byRoutes.put(key, it);
        }
        List<Raptor.Itinerary> list = new ArrayList<>(byRoutes.values());
        list.sort(Comparator.comparingInt(Raptor.Itinerary::arrival).thenComparingInt(Raptor.Itinerary::rides));
        if (list.size() > 5) list = list.subList(0, 5);
        List<Plan> plans = new ArrayList<>();
        for (Raptor.Itinerary it : list) plans.add(build(net, g, o, d, it, when, ext.get(it.accessStop()), oLat, oLon, dLat, dLon, wheelchair));
        if (plans.isEmpty()) return new Result(List.of(), "Nenhuma viagem encontrada nas próximas " + (cfg.searchWindowMinutes() / 60) + " horas com os dados disponíveis.", warnings);
        return new Result(plans, null, warnings);
    }

    private static String signature(Raptor.Itinerary it) {
        StringBuilder sb = new StringBuilder();
        for (Raptor.Step s : it.steps()) if (s.kind().equals("RIDE")) sb.append(s.pattern()).append(':').append(s.trip()).append(':').append(s.dayShift()).append(';');
        return sb.toString();
    }

    private static String routeSignature(TransitNetwork net, Raptor.Itinerary it) {
        StringBuilder sb = new StringBuilder();
        for (Raptor.Step s : it.steps()) if (s.kind().equals("RIDE")) sb.append(net.routeExtId[net.patternRoute[s.pattern()]]).append('>');
        return sb.toString();
    }

    private Plan build(TransitNetwork net, WalkGraph g, WalkCtx o, WalkCtx d, Raptor.Itinerary it, LocalDateTime when, ExternalAccess ext,
                       double oLat, double oLon, double dLat, double dLon, boolean wheelchair) {
        LocalDateTime midnight = when.toLocalDate().atStartOfDay();
        List<Dto.JourneyLeg> legs = new ArrayList<>();
        List<FareService.Ride> rides = new ArrayList<>();
        List<String> routeIds = new ArrayList<>();
        List<String> warnings = new ArrayList<>();
        int seq = 0, walkMeters = 0, wait = 0, dist = 0;
        int firstStop = it.accessStop();
        Raptor.Step firstRide = it.steps().stream().filter(s -> s.kind().equals("RIDE")).findFirst().orElseThrow();
        int t = firstRide.departure() - it.accessSeconds();
        LocalDateTime start = midnight.plusSeconds(t);
        // acesso
        if (ext != null) {
            legs.add(leg(seq++, ext.mode(), oLon, oLat, net.stopLon[firstStop], net.stopLat[firstStop], "Origem", net.stopName[firstStop], ext.meters(),
                    ext.seconds(), midnight.plusSeconds(t), midnight.plusSeconds(t + ext.seconds()), null, null, null, ext.geometry(),
                    "openrouteservice", "OK", List.of("Inclui margem de espera pelo veículo/embarque.")));
            dist += ext.meters();
        } else {
            List<double[]> geom = new ArrayList<>();
            geom.add(new double[]{Geo.round6(oLon), Geo.round6(oLat)});
            int nd = net.stopWalkNode[firstStop];
            geom.addAll(g.pathTo(o.tree(), nd));
            geom.add(new double[]{Geo.round6(net.stopLon[firstStop]), Geo.round6(net.stopLat[firstStop])});
            List<String> notes = new ArrayList<>();
            int steps = g.stepsOnPath(o.tree(), nd);
            if (steps > 0 && !wheelchair) notes.add("O caminho inclui escadas mapeadas.");
            legs.add(leg(seq++, "WALK", oLon, oLat, net.stopLon[firstStop], net.stopLat[firstStop], "Origem", net.stopName[firstStop],
                    it.accessMeters(), it.accessSeconds(), midnight.plusSeconds(t), midnight.plusSeconds(t + it.accessSeconds()), null, null, null, geom,
                    "OpenStreetMap (rede pedonal)", "OK", notes));
            walkMeters += it.accessMeters();
            dist += it.accessMeters();
        }
        int clock = t + (ext != null ? ext.seconds() : it.accessSeconds());
        for (Raptor.Step s : it.steps()) {
            if (s.kind().equals("RIDE")) {
                int p = s.pattern();
                int r = net.patternRoute[p];
                int w = Math.max(0, s.departure() - clock);
                wait += w;
                List<String> stopIds = new ArrayList<>();
                for (int pos = s.boardPos(); pos <= s.alightPos(); pos++) stopIds.add(net.stopExtId[net.patternStops[p][pos]]);
                List<double[]> geom = cutShape(net, p, s.boardPos(), s.alightPos());
                int meters = (int) Math.round(Geo.lengthMeters(geom));
                Map<String, Object> route = new LinkedHashMap<>();
                route.put("id", net.routeExtId[r]);
                route.put("shortName", net.routeShort[r]);
                route.put("longName", net.routeLong[r]);
                route.put("network", net.routeNetwork[r]);
                route.put("type", net.routeType[r]);
                route.put("color", net.routeColor[r]);
                route.put("headsign", net.patternHeadsign[p]);
                route.put("tripId", net.tripExtId[p][s.trip()]);
                route.put("stopsCount", s.alightPos() - s.boardPos());
                route.put("scheduled", true);
                List<String> notes = new ArrayList<>();
                notes.add("Horário programado (GTFS); não é posição em tempo real.");
                if (s.dayShift() != 0) notes.add("Viagem iniciada no dia de serviço anterior.");
                legs.add(new Dto.JourneyLeg(seq, net.routeType[r] == 1 || net.routeType[r] == 2 ? "RAIL" : "BUS",
                        new double[]{net.stopLon[s.fromStop()], net.stopLat[s.fromStop()]}, new double[]{net.stopLon[s.toStop()], net.stopLat[s.toStop()]},
                        net.stopName[s.fromStop()], net.stopName[s.toStop()], meters, s.arrival() - s.departure(),
                        midnight.plusSeconds(s.departure()).toString(), midnight.plusSeconds(s.arrival()).toString(), route, stopIds, w, null, geom,
                        "GTFS " + net.versionLabel, "OK", notes));
                rides.add(new FareService.Ride(seq, net.routeNetwork[r], net.routeExtId[r], net.routeShort[r] != null ? net.routeShort[r] : net.routeExtId[r],
                        null, s.departure()));
                routeIds.add(net.routeExtId[r]);
                seq++;
                dist += meters;
                clock = s.arrival();
            } else {
                // transferência a pé entre pontos
                int a = s.fromStop(), b = s.toStop();
                List<double[]> geom = new ArrayList<>();
                geom.add(new double[]{net.stopLon[a], net.stopLat[a]});
                int na = net.stopWalkNode[a], nb = net.stopWalkNode[b];
                if (na >= 0 && nb >= 0) {
                    WalkGraph.Tree tr = g.shortestPaths(new int[]{na}, new double[]{0}, cfg.transferRadiusMeters() * 2.0, wheelchair);
                    if (tr.reached(nb)) geom.addAll(g.pathTo(tr, nb));
                }
                geom.add(new double[]{net.stopLon[b], net.stopLat[b]});
                int sec = s.arrival() - s.departure();
                legs.add(leg(seq++, "WALK", net.stopLon[a], net.stopLat[a], net.stopLon[b], net.stopLat[b], net.stopName[a], net.stopName[b], s.meters(), sec,
                        midnight.plusSeconds(clock), midnight.plusSeconds(clock + sec), null, null, null, geom, "OpenStreetMap (rede pedonal)", "OK",
                        List.of("Caminhada de conexão entre pontos.")));
                walkMeters += s.meters();
                dist += s.meters();
                clock += sec;
            }
        }
        // egresso
        int lastStop = it.egressStop();
        List<double[]> eg = new ArrayList<>(g.pathTo(d.tree(), net.stopWalkNode[lastStop]));
        Collections.reverse(eg);
        eg.add(0, new double[]{Geo.round6(net.stopLon[lastStop]), Geo.round6(net.stopLat[lastStop])});
        eg.add(new double[]{Geo.round6(dLon), Geo.round6(dLat)});
        legs.add(leg(seq, "WALK", net.stopLon[lastStop], net.stopLat[lastStop], dLon, dLat, net.stopName[lastStop], "Destino", it.egressMeters(),
                it.egressSeconds(), midnight.plusSeconds(clock), midnight.plusSeconds(clock + it.egressSeconds()), null, null, null, eg,
                "OpenStreetMap (rede pedonal)", "OK", List.of()));
        walkMeters += it.egressMeters();
        dist += it.egressMeters();
        LocalDateTime end = midnight.plusSeconds(clock + it.egressSeconds());
        if (wheelchair) warnings.add("O GTFS não informa acessibilidade dos veículos e pontos; confirme com a operadora.");
        return new Plan(legs, rides, start, end, walkMeters, wait, Math.max(0, it.rides() - 1), dist, routeIds, warnings, signature(it),
                net.versionLabel);
    }

    private static Dto.JourneyLeg leg(int seq, String mode, double fLon, double fLat, double tLon, double tLat, String fName, String tName, int meters,
                                      int seconds, LocalDateTime dep, LocalDateTime arr, Map<String, Object> route, List<String> stops, Integer wait,
                                      List<double[]> geom, String source, String status, List<String> notes) {
        return new Dto.JourneyLeg(seq, mode, new double[]{fLon, fLat}, new double[]{tLon, tLat}, fName, tName, meters, seconds, dep.toString(), arr.toString(),
                route, stops, wait, null, geom, source, status, notes);
    }

    /** Recorta o traçado (shapes.txt) entre o ponto de embarque e o de desembarque; sem traçado, liga os pontos em sequência. */
    static List<double[]> cutShape(TransitNetwork net, int p, int boardPos, int alightPos) {
        double[] sh = net.patternShape[p];
        int[] stops = net.patternStops[p];
        List<double[]> out = new ArrayList<>();
        if (sh == null || sh.length < 4) {
            for (int pos = boardPos; pos <= alightPos; pos++) out.add(new double[]{net.stopLon[stops[pos]], net.stopLat[stops[pos]]});
            return out;
        }
        int nPts = sh.length / 2;
        // projeção sequencial de cada ponto no traçado, garantindo ordem crescente
        int idx = 0, startIdx = 0, endIdx = nPts - 1;
        for (int pos = 0; pos <= alightPos; pos++) {
            int s = stops[pos];
            int best = idx;
            double bd = Double.MAX_VALUE;
            int limit = Math.min(nPts, idx + 2000);
            for (int i = idx; i < limit; i++) {
                double dd = Geo.haversine(net.stopLat[s], net.stopLon[s], sh[2 * i + 1], sh[2 * i]);
                if (dd < bd) { bd = dd; best = i; }
            }
            idx = best;
            if (pos == boardPos) startIdx = best;
            if (pos == alightPos) endIdx = best;
        }
        out.add(new double[]{net.stopLon[stops[boardPos]], net.stopLat[stops[boardPos]]});
        for (int i = startIdx; i <= endIdx; i++) out.add(new double[]{Geo.round6(sh[2 * i]), Geo.round6(sh[2 * i + 1])});
        out.add(new double[]{net.stopLon[stops[alightPos]], net.stopLat[stops[alightPos]]});
        return out;
    }
}
