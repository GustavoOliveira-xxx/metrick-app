package br.com.ck.metrick.journey;

import br.com.ck.metrick.common.ApiException;
import br.com.ck.metrick.common.Geo;
import br.com.ck.metrick.common.Holidays;
import br.com.ck.metrick.common.UsageMetrics;
import br.com.ck.metrick.community.NoticeService;
import br.com.ck.metrick.config.MetrickProperties;
import br.com.ck.metrick.cost.CostEngine;
import br.com.ck.metrick.cost.FareService;
import br.com.ck.metrick.region.RegionService;
import br.com.ck.metrick.routing.OrsClient;
import br.com.ck.metrick.transit.RuntimeData;
import br.com.ck.metrick.transit.TransitNetwork;
import br.com.ck.metrick.walk.WalkGraph;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeParseException;
import java.util.*;
import java.util.concurrent.*;

/**
 * Fluxo da comparação: validar entrada e região → identificar meios viáveis → consultar apenas perfis suportados,
 * respeitando cotas → normalizar respostas reais → deduplicar → combinar etapas conectadas → custear por etapa e
 * integração → classificar certeza → ordenar. Modos sem dados ficam indisponíveis com motivo; nunca simulados.
 */
@Service
public class JourneyService {
    private static final Logger log = LoggerFactory.getLogger(JourneyService.class);
    public static final List<String> ALL_MODES = List.of("WALK", "BIKE", "BIKE_SHARE", "CAR", "MOTO", "EV", "TRANSIT", "RIDE_HAIL", "MOTO_APP", "TAXI",
            "WHEELCHAIR", "RIDE_HAIL_TRANSIT");
    private static final ZoneId TZ = ZoneId.of("America/Sao_Paulo");

    private final RegionService regions;
    private final TransitPlanner transit;
    private final OrsClient ors;
    private final CostEngine costs;
    private final FareService fares;
    private final NoticeService notices;
    private final RuntimeData runtime;
    private final MetrickProperties props;
    private final UsageMetrics metrics;
    private final JdbcClient jdbc;
    private final ObjectMapper json;
    private final ExecutorService pool = Executors.newVirtualThreadPerTaskExecutor();

    public JourneyService(RegionService regions, TransitPlanner transit, OrsClient ors, CostEngine costs, FareService fares, NoticeService notices,
                          RuntimeData runtime, MetrickProperties props, UsageMetrics metrics, JdbcClient jdbc, ObjectMapper json) {
        this.regions = regions;
        this.transit = transit;
        this.ors = ors;
        this.costs = costs;
        this.fares = fares;
        this.notices = notices;
        this.runtime = runtime;
        this.props = props;
        this.metrics = metrics;
        this.jdbc = jdbc;
        this.json = json;
    }

    private record Ctx(Dto.JourneyQuery q, RegionService.RegionRef region, LocalDateTime when, String originMun, String pilotMun, int passengers,
                       Set<String> modes) {}

    private static final class Collector {
        final List<Dto.JourneyAlternative> alts = Collections.synchronizedList(new ArrayList<>());
        final Map<String, Dto.ModeStatus> status = new ConcurrentHashMap<>();
        final List<String> warnings = Collections.synchronizedList(new ArrayList<>());

        void unavailable(String mode, String msg) { status.put(mode, new Dto.ModeStatus(mode, "UNAVAILABLE", msg)); }
        void ok(String mode) { status.putIfAbsent(mode, new Dto.ModeStatus(mode, "OK", null)); }
    }

    public Dto.JourneyResponse compare(Dto.JourneyQuery q) {
        double oLat = q.origin().lat(), oLon = q.origin().lon(), dLat = q.destination().lat(), dLon = q.destination().lon();
        double straight = Geo.haversine(oLat, oLon, dLat, dLon);
        if (straight < 30) throw ApiException.validation("Origem e destino estão praticamente no mesmo lugar.");
        RegionService.RegionRef rO = regions.extentContaining(oLat, oLon).orElse(null);
        RegionService.RegionRef rD = regions.extentContaining(dLat, dLon).orElse(null);
        if (rO == null || rD == null || rO.id() != rD.id()) {
            String which = rO == null && rD == null ? "Origem e destino estão" : rO == null ? "A origem está" : rD == null ? "O destino está" : "Origem e destino estão em regiões diferentes e";
            throw ApiException.outOfCoverage(which + " fora da área atendida pelo MetriCK (Taboão da Serra e entorno atendido pelas linhas metropolitanas).");
        }
        LocalDateTime when;
        try {
            when = q.departureAt() == null || q.departureAt().isBlank() ? LocalDateTime.now(TZ).withSecond(0).withNano(0)
                    : LocalDateTime.parse(q.departureAt().length() == 16 ? q.departureAt() + ":00" : q.departureAt().substring(0, Math.min(19, q.departureAt().length())));
        } catch (DateTimeParseException e) {
            throw ApiException.validation("Data/hora de partida inválida. Use o formato AAAA-MM-DDTHH:MM.");
        }
        Set<String> enabled = enabledModes(rO);
        Set<String> modes = new LinkedHashSet<>();
        for (String m : (q.modes() == null || q.modes().isEmpty() ? ALL_MODES : q.modes())) {
            String u = m.toUpperCase(Locale.ROOT);
            if (!ALL_MODES.contains(u)) throw ApiException.validation("Modalidade desconhecida: " + m);
            modes.add(u);
        }
        String pay = q.paymentCondition();
        if (pay != null && !Set.of("CARD", "VALE_TRANSPORTE", "NO_INTEGRATION").contains(pay)) throw ApiException.validation("Condição de pagamento inválida.");
        String originMun = regions.municipalityAt(oLat, oLon).orElse(null);
        Ctx ctx = new Ctx(q, rO, when, originMun, rO.municipalityCode(), q.passengers() == null ? 1 : q.passengers(), modes);
        Collector c = new Collector();
        for (String m : modes) if (!enabled.contains(m) && !m.equals("RIDE_HAIL_TRANSIT")) c.unavailable(m, "Modalidade não habilitada para esta região.");
        modes.removeIf(m -> c.status.containsKey(m));
        metrics.inc("journeys_compare");

        List<Future<?>> tasks = new ArrayList<>();
        if (modes.contains("WALK")) tasks.add(pool.submit(() -> safe(c, "WALK", () -> walk(ctx, c, false))));
        if (modes.contains("WHEELCHAIR")) tasks.add(pool.submit(() -> safe(c, "WHEELCHAIR", () -> wheelchair(ctx, c))));
        boolean wantsRoad = modes.stream().anyMatch(m -> Set.of("CAR", "MOTO", "EV", "RIDE_HAIL", "MOTO_APP", "TAXI").contains(m));
        if (wantsRoad) tasks.add(pool.submit(() -> safe(c, "CAR", () -> road(ctx, c))));
        if (modes.contains("BIKE") || modes.contains("BIKE_SHARE")) tasks.add(pool.submit(() -> safe(c, "BIKE", () -> bike(ctx, c))));
        Future<TransitPlanner.Result> transitTask = null;
        if (modes.contains("TRANSIT")) transitTask = pool.submit(() -> transit.plan(oLat, oLon, dLat, dLon, when, Boolean.TRUE.equals(q.wheelchair()), null));
        for (Future<?> f : tasks) await(f);
        TransitPlanner.Result tr = null;
        if (transitTask != null) {
            try {
                tr = transitTask.get(30, TimeUnit.SECONDS);
                addTransit(ctx, c, tr, "TRANSIT");
            } catch (Exception e) {
                log.error("Falha no planejamento de transporte coletivo", e);
                c.unavailable("TRANSIT", "Falha ao calcular o transporte coletivo.");
            }
        }
        if (modes.contains("RIDE_HAIL_TRANSIT")) {
            try {
                rideHailTransit(ctx, c, tr);
            } catch (OrsClient.OrsUnavailable e) {
                c.unavailable("RIDE_HAIL_TRANSIT", e.getMessage());
            } catch (Exception e) {
                log.warn("Combinação aplicativo + coletivo falhou: {}", e.toString());
                c.unavailable("RIDE_HAIL_TRANSIT", "Não foi possível montar a combinação agora.");
            }
        }
        // ordem estável dos modos
        List<Dto.ModeStatus> statuses = new ArrayList<>();
        for (String m : ALL_MODES) if (c.status.containsKey(m)) statuses.add(c.status.get(m));
        List<Dto.JourneyAlternative> alts = new ArrayList<>(c.alts);
        Map<String, Object> sorting = sort(alts, rO);
        Set<String> routeIds = new HashSet<>();
        for (Dto.JourneyAlternative a : alts) for (Dto.JourneyLeg l : a.orderedLegs()) if (l.route() != null) routeIds.add(String.valueOf(l.route().get("id")));
        List<Map<String, Object>> ns = notices.forRoutes(routeIds, rO.code());
        List<String> warnings = new ArrayList<>(c.warnings);
        Holidays.name(when.toLocalDate()).ifPresent(h -> warnings.add("Data com feriado (" + h + "): o GTFS não informa feriados e a operação pode seguir outra tabela."));
        if (alts.isEmpty()) warnings.add("Nenhuma alternativa disponível com os dados e serviços atuais. Veja o motivo de cada modalidade.");
        return new Dto.JourneyResponse(q.requestId(), rO.code(), rO.name(), when.toString(), alts, statuses, warnings, sorting, ns);
    }

    private Set<String> enabledModes(RegionService.RegionRef r) {
        String cfg = jdbc.sql("SELECT config::text FROM region WHERE id = :id").param("id", r.id()).query(String.class).single();
        Set<String> out = new HashSet<>(ALL_MODES);
        try {
            var n = json.readTree(cfg).path("enabledModes");
            if (n.isArray() && !n.isEmpty()) {
                out.clear();
                for (var x : n) out.add(x.asString());
                if (out.contains("RIDE_HAIL")) out.add("RIDE_HAIL_TRANSIT");
                if (out.contains("BIKE")) out.add("BIKE_SHARE");
                if (out.contains("RIDE_HAIL")) out.add("MOTO_APP");
            }
        } catch (Exception ignored) { }
        return out;
    }

    private interface Work { void run() throws Exception; }

    private void safe(Collector c, String mode, Work w) {
        try {
            w.run();
        } catch (OrsClient.OrsUnavailable e) {
            c.unavailable(mode, e.getMessage());
        } catch (TransitPlanner.Unavailable e) {
            c.unavailable(mode, e.getMessage());
        } catch (Exception e) {
            log.error("Falha ao calcular {}", mode, e);
            c.unavailable(mode, "Falha ao calcular esta modalidade.");
        }
    }

    private static void await(Future<?> f) {
        try {
            f.get(40, TimeUnit.SECONDS);
        } catch (Exception ignored) { }
    }

    private static Dto.Coverage coverage(Ctx ctx, Dto.JourneyQuery q, RegionService regions) {
        boolean oIn = regions.containing(q.origin().lat(), q.origin().lon()).isPresent();
        boolean dIn = regions.containing(q.destination().lat(), q.destination().lon()).isPresent();
        if (oIn && dIn) return new Dto.Coverage("FULL", "Origem e destino em " + ctx.region().name() + ".");
        return new Dto.Coverage("EXTENDED", "Trajeto na área de roteamento ampliada de " + ctx.region().name() + " (municípios vizinhos atendidos pelas linhas metropolitanas).");
    }

    private Dto.JourneyAlternative alt(Ctx ctx, String id, String title, List<String> modes, List<Dto.JourneyLeg> legs, int dist, int dur, Integer wait,
                                       int walk, int transfers, LocalDateTime dep, CostEngine.Result cost, String provider, List<String> warnings,
                                       String dataVersion, Map<String, Object> extras) {
        Map<String, Object> ex = new LinkedHashMap<>(extras == null ? Map.of() : extras);
        if (cost.emissionsNote() != null) ex.put("emissionsNote", cost.emissionsNote());
        if (cost.cost().total() != null && "VEHICLE".equals(cost.cost().perUnit()) && ctx.passengers() > 1)
            ex.put("perPersonIfShared", cost.cost().total().divide(BigDecimal.valueOf(ctx.passengers()), 2, java.math.RoundingMode.HALF_UP));
        return new Dto.JourneyAlternative(id, title, modes, legs, dist, dur, wait, walk, transfers, dep.toString(), dep.plusSeconds(dur).toString(),
                cost.cost(), coverage(ctx, ctx.q(), regions), provider, warnings, dataVersion,
                cost.emissionsKgCo2() == null ? null : Math.round(cost.emissionsKgCo2() * 100) / 100.0, ex);
    }

    // ------------------------------------------------------------------ caminhada (rede própria OSM)

    private void walk(Ctx ctx, Collector c, boolean accessible) {
        String mode = accessible ? "WHEELCHAIR" : "WALK";
        WalkGraph g = runtime.walk();
        if (g == null) { c.unavailable(mode, "Rede de caminhada indisponível."); return; }
        Dto.JourneyQuery q = ctx.q();
        int on = g.nearestNode(q.origin().lat(), q.origin().lon(), 400), dn = g.nearestNode(q.destination().lat(), q.destination().lon(), 400);
        if (on < 0 || dn < 0) { c.unavailable(mode, "Origem ou destino a mais de 400 m da rede de caminhada mapeada."); return; }
        double so = Geo.haversine(q.origin().lat(), q.origin().lon(), g.lat(on), g.lon(on));
        double sd = Geo.haversine(q.destination().lat(), q.destination().lon(), g.lat(dn), g.lon(dn));
        WalkGraph.Tree t = g.shortestPaths(new int[]{on}, new double[]{so}, 20_000, accessible);
        if (!t.reached(dn)) { c.unavailable(mode, accessible ? "Sem caminho sem escadas na rede mapeada." : "Sem caminho a pé na rede mapeada (até 20 km)."); return; }
        int meters = (int) Math.round(t.dist[dn] + sd);
        int seconds = (int) Math.round(meters / props.transit().walkSpeedMps());
        List<double[]> geom = new ArrayList<>();
        geom.add(new double[]{Geo.round6(q.origin().lon()), Geo.round6(q.origin().lat())});
        geom.addAll(g.pathTo(t, dn));
        geom.add(new double[]{Geo.round6(q.destination().lon()), Geo.round6(q.destination().lat())});
        List<String> warnings = new ArrayList<>();
        List<String> notes = new ArrayList<>();
        if (!accessible && g.stepsOnPath(t, dn) > 0) notes.add("O caminho inclui escadas mapeadas.");
        if (accessible) {
            warnings.add("Rota acessível aproximada: evita escadas mapeadas no OpenStreetMap; rampas, guias rebaixadas, largura e inclinação das calçadas podem não estar mapeadas.");
            warnings.add("Tempo estimado pela velocidade de referência de caminhada (4,8 km/h); o tempo real pode variar.");
        }
        if (meters > 5000) warnings.add("Caminhada longa (" + String.format(Locale.ROOT, "%.1f", meters / 1000.0).replace('.', ',') + " km).");
        Dto.JourneyLeg leg = new Dto.JourneyLeg(0, mode, new double[]{q.origin().lon(), q.origin().lat()}, new double[]{q.destination().lon(), q.destination().lat()},
                label(q.origin(), "Origem"), label(q.destination(), "Destino"), meters, seconds, ctx.when().toString(), ctx.when().plusSeconds(seconds).toString(),
                null, null, null, BigDecimal.ZERO.setScale(2), geom, "OpenStreetMap (rede pedonal MetriCK)", "OK", notes);
        c.alts.add(alt(ctx, mode.toLowerCase(), accessible ? "Rota acessível (cadeira de rodas)" : "A pé", List.of(mode), List.of(leg), meters, seconds, 0, meters, 0,
                ctx.when(), costs.walk(), "MetriCK (OpenStreetMap)", warnings, "OSM v" + runtime.walkVersion(), Map.of()));
        c.ok(mode);
    }

    private void wheelchair(Ctx ctx, Collector c) {
        if (ors.configured()) {
            try {
                Dto.JourneyQuery q = ctx.q();
                OrsClient.Route r = ors.directions(OrsClient.Profile.WHEELCHAIR, q.origin().lat(), q.origin().lon(), q.destination().lat(), q.destination().lon());
                Dto.JourneyLeg leg = new Dto.JourneyLeg(0, "WHEELCHAIR", new double[]{q.origin().lon(), q.origin().lat()},
                        new double[]{q.destination().lon(), q.destination().lat()}, label(q.origin(), "Origem"), label(q.destination(), "Destino"),
                        r.distanceMeters(), r.durationSeconds(), ctx.when().toString(), ctx.when().plusSeconds(r.durationSeconds()).toString(), null, null, null,
                        BigDecimal.ZERO.setScale(2), r.geometry(), "openrouteservice (perfil wheelchair)", "OK", List.of());
                c.alts.add(alt(ctx, "wheelchair", "Rota acessível (cadeira de rodas)", List.of("WHEELCHAIR"), List.of(leg), r.distanceMeters(), r.durationSeconds(),
                        0, r.distanceMeters(), 0, ctx.when(), costs.walk(), "openrouteservice",
                        List.of("Perfil de acessibilidade do openrouteservice; depende do mapeamento de calçadas, guias e inclinações no OpenStreetMap."),
                        "OpenStreetMap via openrouteservice", Map.of()));
                c.ok("WHEELCHAIR");
                return;
            } catch (OrsClient.OrsUnavailable e) {
                if (!"NO_ROUTE".equals(e.reason)) log.info("Perfil wheelchair indisponível ({}); usando rede própria.", e.reason);
                else { c.unavailable("WHEELCHAIR", "Nenhuma rota acessível encontrada com os dados mapeados."); return; }
            }
        }
        walk(ctx, c, true);
    }

    private static String label(Dto.Place p, String fallback) {
        return p.label() == null || p.label().isBlank() ? fallback : p.label();
    }

    // ------------------------------------------------------------------ viário (carro, moto, elétrico, aplicativo, táxi)

    private void road(Ctx ctx, Collector c) {
        Dto.JourneyQuery q = ctx.q();
        Set<String> roadModes = new LinkedHashSet<>();
        for (String m : List.of("CAR", "MOTO", "EV", "RIDE_HAIL", "MOTO_APP", "TAXI")) if (ctx.modes().contains(m)) roadModes.add(m);
        OrsClient.Route r;
        try {
            r = ors.directions(OrsClient.Profile.CAR, q.origin().lat(), q.origin().lon(), q.destination().lat(), q.destination().lon());
        } catch (OrsClient.OrsUnavailable e) {
            for (String m : roadModes) c.unavailable(m, e.getMessage());
            return;
        }
        CostEngine.RoadTrip trip = new CostEngine.RoadTrip(r.distanceMeters(), r.durationSeconds(), r.hasTollways(), ctx.originMun(), ctx.pilotMun(), ctx.when(),
                ctx.region().id());
        List<String> trafficNote = List.of("Duração sem trânsito em tempo real (estimativa do provedor de rotas pela velocidade das vias); congestionamentos não são considerados.");
        Map<String, String> titles = Map.of("CAR", "Carro próprio", "MOTO", "Moto própria", "EV", "Carro elétrico", "RIDE_HAIL", "Carro por aplicativo",
                "MOTO_APP", "Moto por aplicativo", "TAXI", "Táxi");
        int passengers = ctx.passengers();
        for (String m : roadModes) {
            if ((m.equals("MOTO") || m.equals("MOTO_APP")) && passengers > (m.equals("MOTO") ? 2 : 1)) {
                c.unavailable(m, "Capacidade da motocicleta insuficiente para " + passengers + " pessoas.");
                continue;
            }
            if (!m.equals("MOTO") && !m.equals("MOTO_APP") && passengers > 4) {
                c.unavailable(m, "Mais de 4 passageiros: um único carro comum não comporta o grupo.");
                continue;
            }
            CostEngine.Result cost = switch (m) {
                case "CAR" -> costs.vehicle("CAR", trip, q);
                case "MOTO" -> costs.vehicle("MOTO", trip, q);
                case "EV" -> costs.vehicle("EV", trip, q);
                case "RIDE_HAIL" -> costs.rideHail("CAR_STANDARD", trip, q.rideHail());
                case "MOTO_APP" -> costs.rideHail("MOTO", trip, null);
                default -> costs.taxi(trip);
            };
            List<String> w = new ArrayList<>(trafficNote);
            String legMode = switch (m) { case "MOTO", "MOTO_APP" -> "MOTORCYCLE"; case "RIDE_HAIL" -> "RIDE_HAIL"; case "TAXI" -> "TAXI"; default -> "CAR"; };
            List<String> notes = new ArrayList<>();
            if (Boolean.TRUE.equals(r.hasTollways())) notes.add("Rota com trecho pedagiado (" + (r.tollwayMeters() / 1000) + " km).");
            if (m.equals("MOTO") || m.equals("MOTO_APP")) notes.add("Traçado aproximado pelo perfil de automóvel.");
            Dto.JourneyLeg leg = new Dto.JourneyLeg(0, legMode, new double[]{q.origin().lon(), q.origin().lat()}, new double[]{q.destination().lon(), q.destination().lat()},
                    label(q.origin(), "Origem"), label(q.destination(), "Destino"), r.distanceMeters(), r.durationSeconds(), ctx.when().toString(),
                    ctx.when().plusSeconds(r.durationSeconds()).toString(), null, null, null, cost.cost().total(), r.geometry(), "openrouteservice", "OK", notes);
            if (cost.cost().status().equals("UNAVAILABLE") && (m.equals("TAXI") || m.equals("RIDE_HAIL") || m.equals("MOTO_APP"))) {
                c.status.put(m, new Dto.ModeStatus(m, "NO_PRICE", cost.cost().warnings().isEmpty() ? "Sem preço disponível." : cost.cost().warnings().get(0)));
            } else c.ok(m);
            c.alts.add(alt(ctx, m.toLowerCase(), titles.get(m), List.of(m), List.of(leg), r.distanceMeters(), r.durationSeconds(), 0, 0, 0, ctx.when(), cost,
                    "openrouteservice", w, "OpenStreetMap via openrouteservice", Map.of()));
        }
    }

    private void bike(Ctx ctx, Collector c) {
        Dto.JourneyQuery q = ctx.q();
        OrsClient.Route r;
        try {
            r = ors.directions(OrsClient.Profile.BIKE, q.origin().lat(), q.origin().lon(), q.destination().lat(), q.destination().lon());
        } catch (OrsClient.OrsUnavailable e) {
            if (ctx.modes().contains("BIKE")) c.unavailable("BIKE", e.getMessage());
            if (ctx.modes().contains("BIKE_SHARE")) c.unavailable("BIKE_SHARE", e.getMessage());
            return;
        }
        CostEngine.RoadTrip trip = new CostEngine.RoadTrip(r.distanceMeters(), r.durationSeconds(), false, ctx.originMun(), ctx.pilotMun(), ctx.when(), ctx.region().id());
        for (String m : List.of("BIKE", "BIKE_SHARE")) {
            if (!ctx.modes().contains(m)) continue;
            CostEngine.Result cost = m.equals("BIKE") ? costs.bikeOwn(q, r.distanceMeters()) : costs.bikeShare(r.durationSeconds(), trip);
            if (m.equals("BIKE_SHARE") && cost.cost().status().equals("UNAVAILABLE")) {
                c.status.put(m, new Dto.ModeStatus(m, "NO_PRICE", cost.cost().warnings().get(0)));
                continue;
            }
            Dto.JourneyLeg leg = new Dto.JourneyLeg(0, "BICYCLE", new double[]{q.origin().lon(), q.origin().lat()}, new double[]{q.destination().lon(), q.destination().lat()},
                    label(q.origin(), "Origem"), label(q.destination(), "Destino"), r.distanceMeters(), r.durationSeconds(), ctx.when().toString(),
                    ctx.when().plusSeconds(r.durationSeconds()).toString(), null, null, null, cost.cost().total(), r.geometry(), "openrouteservice", "OK", List.of());
            c.alts.add(alt(ctx, m.toLowerCase(), m.equals("BIKE") ? "Bicicleta própria" : "Bicicleta compartilhada", List.of(m), List.of(leg), r.distanceMeters(),
                    r.durationSeconds(), 0, 0, 0, ctx.when(), cost, "openrouteservice",
                    List.of("Perfil ciclístico do openrouteservice; prefere vias adequadas, mas verifique a segurança do trajeto."), "OpenStreetMap via openrouteservice", Map.of()));
            c.ok(m);
        }
    }

    // ------------------------------------------------------------------ coletivo

    private void addTransit(Ctx ctx, Collector c, TransitPlanner.Result tr, String modeKey) {
        if (tr.plans().isEmpty()) {
            c.unavailable(modeKey, tr.unavailableReason());
            return;
        }
        c.warnings.addAll(tr.warnings());
        int i = 0;
        for (TransitPlanner.Plan p : tr.plans()) {
            FareService.FareQuote fq = fares.quote(p.rides(), ctx.q().paymentCondition(), ctx.when().toLocalDate());
            CostEngine.Result cost = costs.transit(fq, ctx.passengers());
            List<Dto.JourneyLeg> legs = withLegCosts(p.legs(), cost.cost());
            List<String> w = new ArrayList<>(p.warnings());
            w.add("Horários programados do GTFS oficial (sem posição em tempo real).");
            String title = "Transporte coletivo: " + String.join(" + ", p.rides().stream().map(FareService.Ride::routeLabel).toList());
            int dur = (int) java.time.Duration.between(p.departure(), p.arrival()).getSeconds();
            Map<String, Object> extras = new LinkedHashMap<>();
            List<Map<String, Object>> integrationsAvailable = new ArrayList<>();
            for (FareService.Ride r : p.rides()) for (Map<String, Object> integ : fares.integrationsFor(r.routeId(), ctx.when().toLocalDate())) {
                Map<String, Object> m = new LinkedHashMap<>(integ);
                m.put("route", r.routeLabel());
                integrationsAvailable.add(m);
            }
            if (!integrationsAvailable.isEmpty()) extras.put("officialIntegrations", integrationsAvailable);
            List<String> modes = new ArrayList<>();
            for (Dto.JourneyLeg l : legs) if (!modes.contains(l.mode())) modes.add(l.mode());
            c.alts.add(alt(ctx, "transit-" + (i++), title, modes, legs, p.distanceMeters(), dur, p.waitSeconds(), p.walkMeters(), p.transfers(), p.departure(),
                    cost, "MetriCK RAPTOR (GTFS + OpenStreetMap)", w, p.dataVersion(), extras));
        }
        c.ok(modeKey);
    }

    private static List<Dto.JourneyLeg> withLegCosts(List<Dto.JourneyLeg> legs, Dto.CostBreakdown cost) {
        Map<Integer, BigDecimal> byLeg = new HashMap<>();
        for (Dto.CostItem it : cost.items()) if (it.legSequence() != null && it.amount() != null) byLeg.merge(it.legSequence(), it.amount(), BigDecimal::add);
        List<Dto.JourneyLeg> out = new ArrayList<>();
        for (Dto.JourneyLeg l : legs) {
            BigDecimal v = l.mode().equals("WALK") ? BigDecimal.ZERO.setScale(2) : byLeg.get(l.sequence());
            out.add(new Dto.JourneyLeg(l.sequence(), l.mode(), l.from(), l.to(), l.fromName(), l.toName(), l.distanceMeters(), l.durationSeconds(), l.departure(),
                    l.arrival(), l.route(), l.stopIds(), l.waitSeconds(), v, l.geometry(), l.source(), l.status(), l.notes()));
        }
        return out;
    }

    /**
     * Combinação carro por aplicativo até um ponto/terminal com muitas linhas + transporte coletivo. Só é apresentada quando
     * chega pelo menos 10 minutos antes da melhor alternativa só de coletivo (etapas conectadas em espaço e tempo).
     */
    private void rideHailTransit(Ctx ctx, Collector c, TransitPlanner.Result pure) {
        TransitNetwork net = runtime.transit();
        if (net == null) { c.unavailable("RIDE_HAIL_TRANSIT", "Sem rede de transporte coletivo ativa."); return; }
        if (!ors.configured()) { c.unavailable("RIDE_HAIL_TRANSIT", "Serviço de rotas viárias não configurado."); return; }
        Dto.JourneyQuery q = ctx.q();
        double oLat = q.origin().lat(), oLon = q.origin().lon();
        // candidatos: pontos com muitas linhas entre 1,5 e 8 km da origem, mais próximos do destino que a origem
        double od = Geo.haversine(oLat, oLon, q.destination().lat(), q.destination().lon());
        List<int[]> cand = new ArrayList<>();
        for (int s = 0; s < net.stopCount; s++) {
            int lines = net.stopPatterns[s].length / 2;
            if (lines < 6) continue;
            double d = Geo.haversine(oLat, oLon, net.stopLat[s], net.stopLon[s]);
            if (d < 1500 || d > 8000) continue;
            if (Geo.haversine(net.stopLat[s], net.stopLon[s], q.destination().lat(), q.destination().lon()) > od) continue;
            cand.add(new int[]{s, lines});
        }
        if (cand.isEmpty()) { c.unavailable("RIDE_HAIL_TRANSIT", "Não há pontos de conexão relevantes entre a origem e o destino."); return; }
        cand.sort((a, b) -> b[1] - a[1]);
        if (cand.size() > 12) cand = cand.subList(0, 12);
        List<double[]> targets = cand.stream().map(x -> new double[]{net.stopLat[x[0]], net.stopLon[x[0]]}).toList();
        int[][] m = ors.matrixFrom(OrsClient.Profile.CAR, oLat, oLon, targets);
        List<TransitPlanner.ExternalAccess> ext = new ArrayList<>();
        int pickup = 300; // margem de embarque/espera pelo veículo (premissa explícita)
        for (int i = 0; i < cand.size(); i++) {
            if (m[0][i] < 0) continue;
            int s = cand.get(i)[0];
            ext.add(new TransitPlanner.ExternalAccess(s, m[0][i] + pickup, m[1][i], "RIDE_HAIL", List.of(new double[]{oLon, oLat}, new double[]{net.stopLon[s], net.stopLat[s]})));
        }
        TransitPlanner.Result r = transit.plan(oLat, oLon, q.destination().lat(), q.destination().lon(), ctx.when(), Boolean.TRUE.equals(q.wheelchair()), ext);
        LocalDateTime bestPure = pure == null || pure.plans().isEmpty() ? null : pure.plans().stream().map(TransitPlanner.Plan::arrival).min(Comparator.naturalOrder()).orElse(null);
        int added = 0;
        for (TransitPlanner.Plan p : r.plans()) {
            Dto.JourneyLeg first = p.legs().get(0);
            if (!first.mode().equals("RIDE_HAIL")) continue;
            if (bestPure != null && !p.arrival().isBefore(bestPure.minusMinutes(10))) continue;
            // traçado real da etapa de aplicativo
            OrsClient.Route road = ors.directions(OrsClient.Profile.CAR, oLat, oLon, first.to()[1], first.to()[0]);
            CostEngine.RoadTrip trip = new CostEngine.RoadTrip(road.distanceMeters(), road.durationSeconds(), road.hasTollways(), ctx.originMun(), ctx.pilotMun(),
                    ctx.when(), ctx.region().id());
            CostEngine.Result rh = costs.rideHail("CAR_STANDARD", trip, null);
            FareService.FareQuote fq = fares.quote(p.rides(), q.paymentCondition(), ctx.when().toLocalDate());
            CostEngine.Result tc = costs.transit(fq, ctx.passengers());
            br.com.ck.metrick.cost.Breakdown b = new br.com.ck.metrick.cost.Breakdown().method("COMBINED");
            for (Dto.CostItem it : rh.cost().items())
                b.add(new Dto.CostItem(it.component(), 0, it.amount(), it.amountLow(), it.amountHigh(), it.currency(), it.unit(), it.source(), it.parameters(),
                        it.validAt(), it.applicable(), it.status(), it.label()));
            if (rh.cost().status().equals("UNAVAILABLE")) b.missing("Etapa de carro por aplicativo (sem cotação ou estimativa disponível)");
            b.addAll(tc.cost().items());
            tc.cost().unknownItems().forEach(b::missing);
            tc.cost().assumptions().forEach(b::assume);
            rh.cost().assumptions().forEach(b::assume);
            b.assume("Total combinado = soma das etapas cobradas; integrações aplicadas apenas entre etapas de coletivo.");
            b.assume("Inclui margem de 5 minutos para embarque no aplicativo.");
            List<Dto.JourneyLeg> legs = new ArrayList<>();
            legs.add(new Dto.JourneyLeg(0, "RIDE_HAIL", first.from(), first.to(), first.fromName(), first.toName(), road.distanceMeters(), first.durationSeconds(),
                    first.departure(), first.arrival(), null, null, null, rh.cost().total(), road.geometry(), "openrouteservice", "OK", first.notes()));
            legs.addAll(withLegCosts(p.legs().subList(1, p.legs().size()), tc.cost()));
            int dur = (int) java.time.Duration.between(p.departure(), p.arrival()).getSeconds();
            List<String> modes = new ArrayList<>();
            for (Dto.JourneyLeg l : legs) if (!modes.contains(l.mode())) modes.add(l.mode());
            c.alts.add(alt(ctx, "ride-hail-transit-" + added, "Aplicativo até " + first.toName() + " + coletivo", modes, legs, p.distanceMeters() - first.distanceMeters()
                    + road.distanceMeters(), dur, p.waitSeconds(), p.walkMeters(), p.transfers(), p.departure(), new CostEngine.Result(b.build(), null, null),
                    "openrouteservice + MetriCK RAPTOR", List.of("Combinação gerada porque chega antes da melhor opção só de coletivo."), p.dataVersion(), Map.of()));
            if (++added >= 2) break;
        }
        if (added == 0) c.unavailable("RIDE_HAIL_TRANSIT", "Nenhuma combinação aplicativo + coletivo é significativamente mais rápida que o coletivo direto.");
        else c.ok("RIDE_HAIL_TRANSIT");
    }

    // ------------------------------------------------------------------ ordenação

    private Map<String, Object> sort(List<Dto.JourneyAlternative> alts, RegionService.RegionRef region) {
        Map<String, Double> w = new LinkedHashMap<>(Map.of("cost", 0.45, "time", 0.40, "walking", 0.10, "transfers", 0.05));
        try {
            String cfg = jdbc.sql("SELECT config::text FROM region WHERE id = :id").param("id", region.id()).query(String.class).single();
            var n = json.readTree(cfg).path("rankingWeights");
            for (String k : List.of("cost", "time", "walking", "transfers")) if (n.path(k).isNumber()) w.put(k, n.path(k).asDouble());
        } catch (Exception ignored) { }
        List<Dto.JourneyAlternative> known = alts.stream().filter(a -> a.cost().total() != null).toList();
        double cMin = known.stream().mapToDouble(a -> a.cost().total().doubleValue()).min().orElse(0), cMax = known.stream().mapToDouble(a -> a.cost().total().doubleValue()).max().orElse(0);
        double tMin = alts.stream().mapToDouble(Dto.JourneyAlternative::durationSeconds).min().orElse(0), tMax = alts.stream().mapToDouble(Dto.JourneyAlternative::durationSeconds).max().orElse(0);
        double wMax = alts.stream().mapToDouble(Dto.JourneyAlternative::walkingDistanceMeters).max().orElse(0);
        double trMax = alts.stream().mapToDouble(Dto.JourneyAlternative::transfers).max().orElse(0);
        Map<String, Double> score = new HashMap<>();
        for (Dto.JourneyAlternative a : alts) {
            if (a.cost().total() == null) continue;
            double s = w.get("cost") * norm(a.cost().total().doubleValue(), cMin, cMax) + w.get("time") * norm(a.durationSeconds(), tMin, tMax)
                    + w.get("walking") * norm(a.walkingDistanceMeters(), 0, wMax) + w.get("transfers") * norm(a.transfers(), 0, trMax);
            score.put(a.id(), Math.round(s * 1000) / 1000.0);
        }
        List<String> fastest = alts.stream().sorted(Comparator.comparingInt(Dto.JourneyAlternative::durationSeconds)).map(Dto.JourneyAlternative::id).toList();
        List<String> cheapest = new ArrayList<>(known.stream().sorted(Comparator.comparing((Dto.JourneyAlternative a) -> a.cost().total())
                .thenComparingInt(Dto.JourneyAlternative::durationSeconds)).map(Dto.JourneyAlternative::id).toList());
        List<String> balanced = new ArrayList<>(alts.stream().filter(a -> score.containsKey(a.id())).sorted(Comparator.comparing(a -> score.get(a.id())))
                .map(Dto.JourneyAlternative::id).toList());
        for (Dto.JourneyAlternative a : alts) if (a.cost().total() == null) { cheapest.add(a.id()); balanced.add(a.id()); }
        boolean dependsOnEstimates = known.stream().anyMatch(a -> Set.of("ESTIMATED", "MIXED").contains(a.cost().status()));
        alts.sort(Comparator.comparingInt(a -> balanced.indexOf(a.id())));
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("default", "BALANCED");
        out.put("weights", w);
        out.put("normalization", "Mínimo-máximo entre as alternativas com custo conhecido; custos indisponíveis ou incompletos ficam ao final.");
        out.put("orders", Map.of("FASTEST", fastest, "CHEAPEST", cheapest, "BALANCED", balanced));
        out.put("scores", score);
        out.put("cheapestDependsOnEstimates", dependsOnEstimates);
        return out;
    }

    private static double norm(double v, double min, double max) {
        return max - min < 1e-9 ? 0 : (v - min) / (max - min);
    }
}
