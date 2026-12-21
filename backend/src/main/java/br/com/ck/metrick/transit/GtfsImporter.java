package br.com.ck.metrick.transit;

import br.com.ck.metrick.catalog.DatasetService;
import br.com.ck.metrick.common.ApiException;
import br.com.ck.metrick.common.ClientKeys;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

import java.io.IOException;
import java.io.InputStream;
import java.math.BigDecimal;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/**
 * Importa um feed GTFS: valida, recorta pela extensão de roteamento da região (viagens com ao menos uma parada
 * dentro da extensão, mantidas inteiras) e comprime stop_times em padrões de parada sem perda.
 * Dados inválidos geram versão REJECTED e nunca sobrescrevem a versão ativa.
 */
@Service
public class GtfsImporter {
    private static final Logger log = LoggerFactory.getLogger(GtfsImporter.class);
    private static final DateTimeFormatter D = DateTimeFormatter.BASIC_ISO_DATE;

    private final JdbcClient jdbc;
    private final JdbcTemplate tpl;
    private final DatasetService datasets;
    private final TransactionTemplate tx;

    public GtfsImporter(JdbcClient jdbc, JdbcTemplate tpl, DatasetService datasets, TransactionTemplate tx) {
        this.jdbc = jdbc;
        this.tpl = tpl;
        this.datasets = datasets;
        this.tx = tx;
    }

    public record Result(long datasetVersionId, boolean duplicate, String status, Map<String, Object> stats, List<String> warnings, List<String> errors) {}

    private record StopRec(String name, double lat, double lon) {}
    private record TripRec(String route, String service, Integer direction, String headsign, String shape) {}
    private record PatternKey(String route, Integer direction, String headsign, String shape, List<String> stops, List<Integer> arr, List<Integer> dep) {}

    public Result importZip(Path zipPath, String sourceCode, long regionId, double[] extent, String sourceUrl, OffsetDateTime collectedAt, Long adminId) throws IOException {
        String checksum = ClientKeys.sha256(zipPath);
        Optional<Long> dup = datasets.findByChecksum(sourceCode, "GTFS", checksum, regionId);
        if (dup.isPresent()) {
            return new Result(dup.get(), true, "DUPLICATE", Map.of(), List.of("Arquivo idêntico já importado (mesmo checksum)."), List.of());
        }
        List<String> warnings = new ArrayList<>();
        List<String> errors = new ArrayList<>();
        String busNetwork = sourceCode.startsWith("ARTESP") ? "ARTESP" : sourceCode.startsWith("SPTRANS") ? "SPTRANS" : sourceCode;

        try (ZipFile zip = new ZipFile(zipPath.toFile())) {
            for (String req : List.of("agency.txt", "routes.txt", "trips.txt", "stops.txt", "stop_times.txt")) {
                if (entry(zip, req) == null) errors.add("Arquivo obrigatório ausente: " + req);
            }
            if (entry(zip, "calendar.txt") == null && entry(zip, "calendar_dates.txt") == null)
                errors.add("Feed sem calendar.txt e sem calendar_dates.txt.");
            if (!errors.isEmpty()) return rejected(sourceCode, regionId, checksum, sourceUrl, collectedAt, warnings, errors, adminId);

            // 1. Pontos
            Map<String, StopRec> stops = new HashMap<>();
            Set<String> stopsInExtent = new HashSet<>();
            try (Csv c = csv(zip, "stops.txt")) {
                while (c.next()) {
                    String id = c.get("stop_id");
                    String lt = c.get("stop_lat"), ln = c.get("stop_lon");
                    if (id == null || lt == null || ln == null) continue; // estações-pai sem coordenada etc.
                    double lat = Double.parseDouble(lt), lon = Double.parseDouble(ln);
                    if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat == 0 && lon == 0)) {
                        warnings.add("Ponto " + id + " com coordenadas inválidas ignorado.");
                        continue;
                    }
                    stops.put(id, new StopRec(c.get("stop_name"), lat, lon));
                    if (lon >= extent[0] && lon <= extent[2] && lat >= extent[1] && lat <= extent[3]) stopsInExtent.add(id);
                }
            }
            if (stopsInExtent.isEmpty()) {
                errors.add("Nenhum ponto do feed está dentro da extensão de roteamento da região.");
                return rejected(sourceCode, regionId, checksum, sourceUrl, collectedAt, warnings, errors, adminId);
            }

            // 2. Viagens que tocam a extensão (passagem 1 em stop_times)
            Set<String> keepTrips = new HashSet<>();
            try (Csv c = csv(zip, "stop_times.txt")) {
                while (c.next()) {
                    if (stopsInExtent.contains(c.get("stop_id"))) keepTrips.add(c.get("trip_id"));
                }
            }
            Map<String, TripRec> trips = new HashMap<>();
            try (Csv c = csv(zip, "trips.txt")) {
                while (c.next()) {
                    String id = c.get("trip_id");
                    if (!keepTrips.contains(id)) continue;
                    String dir = c.get("direction_id");
                    trips.put(id, new TripRec(c.get("route_id"), c.get("service_id"), dir == null ? null : Integer.valueOf(dir),
                            c.get("trip_headsign"), c.get("shape_id")));
                }
            }
            Set<String> keepRoutes = new HashSet<>();
            trips.values().forEach(t -> keepRoutes.add(t.route()));

            // 3. stop_times -> padrões (passagem 2). Requer linhas agrupadas por trip_id (verificado).
            Map<PatternKey, Integer> patternIdx = new LinkedHashMap<>();
            List<PatternKey> patterns = new ArrayList<>();
            Map<String, int[]> tripPattern = new HashMap<>(); // trip -> {pattern, firstDeparture}
            Set<String> finished = new HashSet<>();
            int[] badTimes = {0};
            int stopTimeRows = 0;
            try (Csv c = csv(zip, "stop_times.txt")) {
                String curTrip = null;
                TreeMap<Integer, String[]> rows = new TreeMap<>();
                while (true) {
                    boolean has = c.next();
                    String tid = has ? c.get("trip_id") : null;
                    if (!has || !Objects.equals(tid, curTrip)) {
                        if (curTrip != null && !rows.isEmpty()) {
                            if (!finished.add(curTrip)) throw new IOException("stop_times.txt não está agrupado por trip_id (viagem " + curTrip + ").");
                            buildTrip(curTrip, rows, trips.get(curTrip), stops, patternIdx, patterns, tripPattern, badTimes);
                        }
                        rows = new TreeMap<>();
                        curTrip = tid;
                    }
                    if (!has) break;
                    if (!keepTrips.contains(tid)) continue;
                    stopTimeRows++;
                    int seq = Integer.parseInt(c.get("stop_sequence"));
                    rows.put(seq, new String[]{c.get("stop_id"), c.get("arrival_time"), c.get("departure_time")});
                }
            }
            if (badTimes[0] > 0) warnings.add(badTimes[0] + " viagens descartadas por horários ausentes ou decrescentes.");
            int noTimes = 0;
            for (String t : trips.keySet()) if (!tripPattern.containsKey(t)) noTimes++;
            if (noTimes > 0) warnings.add(noTimes + " viagens sem stop_times utilizáveis foram ignoradas.");
            if (tripPattern.isEmpty()) {
                errors.add("Nenhuma viagem válida na extensão.");
                return rejected(sourceCode, regionId, checksum, sourceUrl, collectedAt, warnings, errors, adminId);
            }

            // 4. Shapes usados
            Set<String> shapeIds = new HashSet<>();
            for (PatternKey p : patterns) if (p.shape() != null) shapeIds.add(p.shape());
            Map<String, TreeMap<Integer, double[]>> shapes = new HashMap<>();
            if (entry(zip, "shapes.txt") != null && !shapeIds.isEmpty()) {
                try (Csv c = csv(zip, "shapes.txt")) {
                    while (c.next()) {
                        String sid = c.get("shape_id");
                        if (!shapeIds.contains(sid)) continue;
                        shapes.computeIfAbsent(sid, k -> new TreeMap<>()).put(Integer.parseInt(c.get("shape_pt_sequence")),
                                new double[]{Double.parseDouble(c.get("shape_pt_lon")), Double.parseDouble(c.get("shape_pt_lat"))});
                    }
                }
            } else if (shapeIds.isEmpty()) {
                warnings.add("Feed sem shapes: geometria dos trajetos será a sequência de pontos.");
            }

            // 5. Calendário
            Set<String> services = new HashSet<>();
            tripPattern.keySet().forEach(t -> services.add(trips.get(t).service()));
            List<Object[]> calendars = new ArrayList<>();
            LocalDate minStart = null, maxEnd = null;
            if (entry(zip, "calendar.txt") != null) {
                try (Csv c = csv(zip, "calendar.txt")) {
                    while (c.next()) {
                        String sid = c.get("service_id");
                        if (!services.contains(sid)) continue;
                        String days = c.get("monday") + c.get("tuesday") + c.get("wednesday") + c.get("thursday") + c.get("friday") + c.get("saturday") + c.get("sunday");
                        LocalDate s = LocalDate.parse(c.get("start_date"), D), e = LocalDate.parse(c.get("end_date"), D);
                        calendars.add(new Object[]{sid, days, s, e});
                        minStart = minStart == null || s.isBefore(minStart) ? s : minStart;
                        maxEnd = maxEnd == null || e.isAfter(maxEnd) ? e : maxEnd;
                    }
                }
            }
            List<Object[]> calDates = new ArrayList<>();
            if (entry(zip, "calendar_dates.txt") != null) {
                try (Csv c = csv(zip, "calendar_dates.txt")) {
                    while (c.next()) {
                        String sid = c.get("service_id");
                        if (!services.contains(sid)) continue;
                        calDates.add(new Object[]{sid, LocalDate.parse(c.get("date"), D), Integer.parseInt(c.get("exception_type"))});
                    }
                }
            } else {
                warnings.add("Calendário sem calendar_dates.txt: feriados e exceções não são considerados.");
            }
            if (maxEnd != null && maxEnd.isBefore(LocalDate.now().plusDays(30)))
                warnings.add("Vigência do calendário termina em " + maxEnd + "; verifique se há versão mais recente na fonte.");

            // 6. Agências, rotas, tarifas
            List<String[]> agencies = new ArrayList<>();
            try (Csv c = csv(zip, "agency.txt")) {
                while (c.next()) agencies.add(new String[]{Objects.requireNonNullElse(c.get("agency_id"), "_"), c.get("agency_name"), c.get("agency_url"), c.get("agency_phone"), c.get("agency_timezone")});
            }
            List<String[]> routes = new ArrayList<>();
            try (Csv c = csv(zip, "routes.txt")) {
                while (c.next()) {
                    String rid = c.get("route_id");
                    if (!keepRoutes.contains(rid)) continue;
                    routes.add(new String[]{rid, Objects.requireNonNullElse(c.get("agency_id"), "_"), c.get("route_short_name"), c.get("route_long_name"),
                            c.get("route_type"), c.get("route_color"), c.get("route_text_color")});
                }
            }
            Map<String, BigDecimal[]> fareById = new HashMap<>(); // fare_id -> {price}
            Map<String, String> fareCurrency = new HashMap<>();
            if (entry(zip, "fare_attributes.txt") != null) {
                try (Csv c = csv(zip, "fare_attributes.txt")) {
                    while (c.next()) {
                        fareById.put(c.get("fare_id"), new BigDecimal[]{new BigDecimal(c.get("price"))});
                        fareCurrency.put(c.get("fare_id"), c.get("currency_type"));
                    }
                }
            }
            Map<String, String> routeFare = new HashMap<>();
            int zonalRules = 0;
            if (entry(zip, "fare_rules.txt") != null) {
                try (Csv c = csv(zip, "fare_rules.txt")) {
                    while (c.next()) {
                        if (c.get("origin_id") != null || c.get("destination_id") != null || c.get("contains_id") != null) { zonalRules++; continue; }
                        String r = c.get("route_id");
                        if (r != null && keepRoutes.contains(r)) routeFare.put(r, c.get("fare_id"));
                    }
                }
            }
            if (zonalRules > 0) warnings.add(zonalRules + " regras tarifárias zonais não suportadas foram ignoradas.");
            int routesWithoutFare = 0;
            for (String[] r : routes) {
                String f = routeFare.get(r[0]);
                BigDecimal[] p = f == null ? null : fareById.get(f);
                if (p == null || p[0].signum() <= 0) routesWithoutFare++;
            }
            if (routesWithoutFare > 0) warnings.add(routesWithoutFare + " linhas sem tarifa válida no feed: o custo dessas linhas ficará incompleto.");

            Map<String, Object> stats = new LinkedHashMap<>();
            stats.put("routes", routes.size());
            stats.put("trips", tripPattern.size());
            stats.put("patterns", patterns.size());
            stats.put("stopTimesRows", stopTimeRows);
            stats.put("stopsInExtent", stopsInExtent.size());
            stats.put("shapes", shapes.size());
            stats.put("services", services.size());
            stats.put("fareRoutes", routes.size() - routesWithoutFare);
            stats.put("calendarStart", minStart == null ? null : minStart.toString());
            stats.put("calendarEnd", maxEnd == null ? null : maxEnd.toString());
            Map<String, Object> coverage = Map.of("extent", extent, "description",
                    "Viagens com ao menos um ponto dentro da extensão de roteamento, mantidas inteiras.");

            final LocalDate vf = minStart, vt = maxEnd;
            final List<Object[]> fCal = calendars, fCalDates = calDates;
            long dsv = tx.execute(st -> {
                long id = datasets.create(new DatasetService.NewVersion(sourceCode, regionId, "GTFS", label(sourceCode, collectedAt),
                        checksum, collectedAt, vf, vt, sourceUrl, coverage, stats, warnings, List.of(), null, adminId));
                persist(id, busNetwork, agencies, routes, stops, patterns, tripPattern, trips, shapes, fCal, fCalDates, routeFare, fareById, fareCurrency, regionId, vf);
                return id;
            });
            log.info("GTFS {} importado: versão {} {}", sourceCode, dsv, stats);
            return new Result(dsv, false, "VALIDATED", stats, warnings, errors);
        } catch (IOException | RuntimeException e) {
            if (e instanceof ApiException ae) throw ae;
            log.warn("Falha ao importar GTFS", e);
            errors.add("Falha ao ler o feed: " + e.getMessage());
            return rejected(sourceCode, regionId, checksum, sourceUrl, collectedAt, warnings, errors, adminId);
        }
    }

    private static String label(String source, OffsetDateTime collected) {
        return source + " " + (collected == null ? OffsetDateTime.now() : collected).toLocalDate();
    }

    private Result rejected(String sourceCode, long regionId, String checksum, String url, OffsetDateTime collectedAt, List<String> warnings, List<String> errors, Long adminId) {
        long id = datasets.create(new DatasetService.NewVersion(sourceCode, regionId, "GTFS", label(sourceCode, collectedAt) + " (rejeitado)",
                checksum, collectedAt, null, null, url, Map.of(), Map.of(), warnings, errors, null, adminId));
        return new Result(id, false, "REJECTED", Map.of(), warnings, errors);
    }

    private static ZipEntry entry(ZipFile zip, String name) {
        ZipEntry e = zip.getEntry(name);
        if (e != null) return e;
        // feeds com subpasta
        return zip.stream().filter(z -> z.getName().endsWith("/" + name)).findFirst().orElse(null);
    }

    private static Csv csv(ZipFile zip, String name) throws IOException {
        ZipEntry e = entry(zip, name);
        InputStream in = zip.getInputStream(e);
        return new Csv(in);
    }

    private static void buildTrip(String tripId, TreeMap<Integer, String[]> rows, TripRec trip, Map<String, StopRec> stops,
                                  Map<PatternKey, Integer> patternIdx, List<PatternKey> patterns, Map<String, int[]> tripPattern, int[] bad) {
        if (trip == null || rows.size() < 2) return;
        List<String> st = new ArrayList<>(rows.size());
        List<Integer> arr = new ArrayList<>(rows.size()), dep = new ArrayList<>(rows.size());
        Integer first = null;
        int prev = -1;
        for (String[] r : rows.values()) {
            if (!stops.containsKey(r[0])) { bad[0]++; return; }
            Integer a = Csv.seconds(r[1]), d = Csv.seconds(r[2]);
            if (a == null && d == null) { bad[0]++; return; } // sem interpolação própria: não inventar horários
            if (a == null) a = d;
            if (d == null) d = a;
            if (first == null) first = d;
            if (a < prev || d < a) { bad[0]++; return; }
            prev = d;
            st.add(r[0]);
            arr.add(a - first);
            dep.add(d - first);
        }
        PatternKey k = new PatternKey(trip.route(), trip.direction(), trip.headsign(), trip.shape(), st, arr, dep);
        Integer idx = patternIdx.get(k);
        if (idx == null) {
            idx = patterns.size();
            patternIdx.put(k, idx);
            patterns.add(k);
        }
        tripPattern.put(tripId, new int[]{idx, first});
    }

    private void persist(long dsv, String busNetwork, List<String[]> agencies, List<String[]> routes, Map<String, StopRec> stops,
                         List<PatternKey> patterns, Map<String, int[]> tripPattern, Map<String, TripRec> trips,
                         Map<String, TreeMap<Integer, double[]>> shapes, List<Object[]> calendars, List<Object[]> calDates,
                         Map<String, String> routeFare, Map<String, BigDecimal[]> fareById, Map<String, String> fareCurrency,
                         long regionId, LocalDate validFrom) {
        tpl.batchUpdate("INSERT INTO transit_agency(dataset_version_id, external_id, name, url, phone, timezone) VALUES (?,?,?,?,?,?)",
                agencies.stream().map(a -> new Object[]{dsv, a[0], a[1] == null ? a[0] : a[1], a[2], a[3], a[4]}).toList());
        Map<String, Long> agencyIds = idMap("transit_agency", dsv);
        List<Object[]> rr = new ArrayList<>();
        for (String[] r : routes) {
            int type = r[4] == null ? 3 : Integer.parseInt(r[4]);
            String network = (type == 1 || type == 2 || type == 12) ? "RAIL" : busNetwork;
            Long ag = agencyIds.getOrDefault(r[1], agencyIds.size() == 1 ? agencyIds.values().iterator().next() : null);
            rr.add(new Object[]{dsv, r[0], ag, r[2], r[3], type, network, r[5], r[6]});
        }
        tpl.batchUpdate("INSERT INTO transit_route(dataset_version_id, external_id, agency_id, short_name, long_name, route_type, network, color, text_color) VALUES (?,?,?,?,?,?,?,?,?)", rr);
        Map<String, Long> routeIds = idMap("transit_route", dsv);

        Set<String> usedStops = new HashSet<>();
        patterns.forEach(p -> usedStops.addAll(p.stops()));
        tpl.batchUpdate("INSERT INTO transit_stop(dataset_version_id, external_id, name, geom) VALUES (?,?,?,ST_SetSRID(ST_MakePoint(?,?),4326))",
                usedStops.stream().map(s -> {
                    StopRec r = stops.get(s);
                    return new Object[]{dsv, s, r.name(), r.lon(), r.lat()};
                }).toList(), 1000, (ps, a) -> { for (int i = 0; i < a.length; i++) ps.setObject(i + 1, a[i]); });
        Map<String, Long> stopIds = idMap("transit_stop", dsv);

        for (Map.Entry<String, TreeMap<Integer, double[]>> e : shapes.entrySet()) {
            if (e.getValue().size() < 2) continue;
            StringBuilder wkt = new StringBuilder("LINESTRING(");
            boolean first = true;
            for (double[] p : e.getValue().values()) {
                if (!first) wkt.append(',');
                wkt.append(p[0]).append(' ').append(p[1]);
                first = false;
            }
            wkt.append(')');
            tpl.update("INSERT INTO transit_shape(dataset_version_id, external_id, geom) VALUES (?,?,ST_Simplify(ST_GeomFromText(?,4326),0.000005))",
                    dsv, e.getKey(), wkt.toString());
        }
        Map<String, Long> shapeIds = idMap("transit_shape", dsv);

        long[] patternDbIds = new long[patterns.size()];
        for (int i = 0; i < patterns.size(); i++) {
            PatternKey p = patterns.get(i);
            patternDbIds[i] = jdbc.sql("""
                    INSERT INTO transit_pattern(dataset_version_id, route_id, direction_id, headsign, shape_id, stop_count)
                    VALUES (:d,:r,:dir,:h,:s,:n) RETURNING id""")
                    .param("d", dsv).param("r", routeIds.get(p.route())).param("dir", p.direction()).param("h", p.headsign())
                    .param("s", p.shape() == null ? null : shapeIds.get(p.shape())).param("n", p.stops().size())
                    .query(Long.class).single();
        }
        List<Object[]> ps = new ArrayList<>();
        for (int i = 0; i < patterns.size(); i++) {
            PatternKey p = patterns.get(i);
            for (int s = 0; s < p.stops().size(); s++)
                ps.add(new Object[]{patternDbIds[i], s, stopIds.get(p.stops().get(s)), p.arr().get(s), p.dep().get(s)});
        }
        tpl.batchUpdate("INSERT INTO transit_pattern_stop(pattern_id, seq, stop_id, arrival_offset, departure_offset) VALUES (?,?,?,?,?)", ps);
        List<Object[]> tr = new ArrayList<>(tripPattern.size());
        tripPattern.forEach((t, v) -> tr.add(new Object[]{dsv, t, patternDbIds[v[0]], trips.get(t).service(), v[1]}));
        tpl.batchUpdate("INSERT INTO transit_trip(dataset_version_id, external_id, pattern_id, service_id, first_departure) VALUES (?,?,?,?,?)", tr);
        tpl.batchUpdate("INSERT INTO service_calendar(dataset_version_id, service_id, days, start_date, end_date) VALUES (?,?,?,?,?)",
                calendars.stream().map(c -> new Object[]{dsv, c[0], c[1], c[2], c[3]}).toList());
        tpl.batchUpdate("INSERT INTO service_calendar_date(dataset_version_id, service_id, date, exception_type) VALUES (?,?,?,?)",
                calDates.stream().map(c -> new Object[]{dsv, c[0], c[1], c[2]}).toList());
        // Pontos: município (IBGE) para indicadores e filtros
        jdbc.sql("""
                UPDATE transit_stop s SET municipality_code = t.code FROM territory_unit t
                WHERE s.dataset_version_id = :d AND t.kind = 'MUNICIPALITY' AND ST_Contains(t.geom, s.geom)""").param("d", dsv).update();
        jdbc.sql("""
                UPDATE transit_route r SET serves_pilot = EXISTS (
                  SELECT 1 FROM transit_pattern p JOIN transit_pattern_stop ps ON ps.pattern_id = p.id
                  JOIN transit_stop s ON s.id = ps.stop_id JOIN region g ON g.id = :reg
                  WHERE p.route_id = r.id AND ST_Contains(g.boundary, s.geom))
                WHERE r.dataset_version_id = :d""").param("reg", regionId).param("d", dsv).update();
        // Tarifas do feed (pendentes até a ativação da versão)
        List<Object[]> fares = new ArrayList<>();
        for (String[] r : routes) {
            String f = routeFare.get(r[0]);
            BigDecimal[] p = f == null ? null : fareById.get(f);
            if (p == null || p[0].signum() <= 0) continue;
            String cur = Objects.requireNonNullElse(fareCurrency.get(f), "BRL");
            int type = r[4] == null ? 3 : Integer.parseInt(r[4]);
            String network = (type == 1 || type == 2 || type == 12) ? "RAIL" : busNetwork;
            fares.add(new Object[]{regionId, network, r[0], "Tarifa da linha " + Objects.requireNonNullElse(r[2], r[0]), p[0], cur,
                    validFrom == null ? LocalDate.now() : validFrom, dsv});
        }
        tpl.batchUpdate("""
                INSERT INTO fare_product(region_id, network, route_external_id, name, amount, currency, payment_condition, valid_from, origin, dataset_version_id, status, evidence)
                VALUES (?,?,?,?,?,?,'ANY',?,'GTFS',?,'PENDING','fare_attributes.txt/fare_rules.txt do feed')""", fares);
    }

    private Map<String, Long> idMap(String table, long dsv) {
        Map<String, Long> m = new HashMap<>();
        jdbc.sql("SELECT external_id, id FROM " + table + " WHERE dataset_version_id = :d").param("d", dsv)
                .query((rs, i) -> m.put(rs.getString(1), rs.getLong(2))).list();
        return m;
    }
}
