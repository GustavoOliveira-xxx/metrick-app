package br.com.ck.metrick.routing;

import br.com.ck.metrick.common.UsageMetrics;
import br.com.ck.metrick.config.MetrickProperties;
import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.*;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Cliente do openrouteservice (HeiGIT). A chave fica somente no backend. Respeita cotas diárias e por minuto do plano
 * gratuito, usa cache e tempo limite, e nunca substitui falhas por resultados simulados: em erro, o modo fica indisponível.
 */
@Component
public class OrsClient {
    private static final Logger log = LoggerFactory.getLogger(OrsClient.class);

    public enum Profile {
        CAR("driving-car"), BIKE("cycling-regular"), WALK("foot-walking"), WHEELCHAIR("wheelchair");
        public final String code;
        Profile(String c) { this.code = c; }
    }

    public record Route(int distanceMeters, int durationSeconds, List<double[]> geometry, Boolean hasTollways, int tollwayMeters,
                        String profile) {}

    public static final class OrsUnavailable extends RuntimeException {
        public final String reason;
        public OrsUnavailable(String reason, String message) {
            super(message);
            this.reason = reason;
        }
    }

    public record Place(String label, String name, double lat, double lon, String layer, String locality, String source) {}

    private final HttpClient http;
    private final ObjectMapper json;
    private final MetrickProperties.Ors cfg;
    private final UsageMetrics metrics;
    private final Cache<String, Route> routeCache = Caffeine.newBuilder().maximumSize(5_000).expireAfterWrite(Duration.ofHours(12)).build();
    private final Cache<String, List<Place>> geoCache = Caffeine.newBuilder().maximumSize(5_000).expireAfterWrite(Duration.ofHours(24)).build();
    private final Cache<String, int[][]> matrixCache = Caffeine.newBuilder().maximumSize(500).expireAfterWrite(Duration.ofHours(6)).build();

    private final Map<String, Quota> quotas = new HashMap<>();

    private static final class Quota {
        final int perDay, perMinute;
        LocalDate day = LocalDate.now(ZoneOffset.UTC);
        final AtomicInteger usedToday = new AtomicInteger();
        final Deque<Long> lastMinute = new ArrayDeque<>();
        Quota(int perDay, int perMinute) { this.perDay = perDay; this.perMinute = perMinute; }

        synchronized boolean take() {
            LocalDate today = LocalDate.now(ZoneOffset.UTC);
            if (!today.equals(day)) { day = today; usedToday.set(0); }
            long now = System.currentTimeMillis();
            while (!lastMinute.isEmpty() && now - lastMinute.peekFirst() > 60_000) lastMinute.pollFirst();
            // margem de 5% para não esgotar a cota diária com consultas de rotina
            if (usedToday.get() >= perDay * 0.95 || lastMinute.size() >= perMinute) return false;
            usedToday.incrementAndGet();
            lastMinute.addLast(now);
            return true;
        }
    }

    public OrsClient(HttpClient http, ObjectMapper json, MetrickProperties props, UsageMetrics metrics) {
        this.http = http;
        this.json = json;
        this.cfg = props.ors();
        this.metrics = metrics;
        quotas.put("directions", new Quota(cfg.directionsPerDay(), cfg.directionsPerMinute()));
        quotas.put("matrix", new Quota(cfg.matrixPerDay(), cfg.matrixPerMinute()));
        quotas.put("geocode", new Quota(cfg.geocodePerDay(), cfg.geocodePerMinute()));
    }

    public boolean configured() {
        return cfg.configured();
    }

    public Map<String, Object> quotaStatus() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("configured", configured());
        quotas.forEach((k, q) -> m.put(k, Map.of("usedToday", q.usedToday.get(), "perDay", q.perDay, "perMinute", q.perMinute)));
        return m;
    }

    private void acquire(String kind) {
        if (!configured()) throw new OrsUnavailable("NOT_CONFIGURED", "Serviço de rotas viárias não configurado (chave openrouteservice ausente).");
        if (!quotas.get(kind).take()) {
            metrics.inc("ors_quota_exhausted");
            throw new OrsUnavailable("QUOTA", "Limite gratuito do serviço de rotas atingido no momento. Tente novamente mais tarde.");
        }
        metrics.inc("ors_" + kind);
    }

    private static String key(double v) {
        return String.format(Locale.ROOT, "%.5f", v);
    }

    public Route directions(Profile profile, double fromLat, double fromLon, double toLat, double toLon) {
        String ck = profile.code + ":" + key(fromLat) + "," + key(fromLon) + ":" + key(toLat) + "," + key(toLon);
        Route cached = routeCache.getIfPresent(ck);
        if (cached != null) return cached;
        acquire("directions");
        ObjectNode body = json.createObjectNode();
        ArrayNode coords = body.putArray("coordinates");
        coords.addArray().add(fromLon).add(fromLat);
        coords.addArray().add(toLon).add(toLat);
        body.put("instructions", false);
        body.put("units", "m");
        if (profile == Profile.CAR) body.putArray("extra_info").add("tollways");
        JsonNode res = post("/v2/directions/" + profile.code + "/geojson", body);
        JsonNode f = res.path("features").path(0);
        if (f.isMissingNode()) throw new OrsUnavailable("NO_ROUTE", "Nenhuma rota encontrada para este perfil.");
        JsonNode summary = f.path("properties").path("summary");
        List<double[]> geom = new ArrayList<>();
        for (JsonNode c : f.path("geometry").path("coordinates")) geom.add(new double[]{c.get(0).asDouble(), c.get(1).asDouble()});
        Boolean toll = null;
        int tollMeters = 0;
        JsonNode tw = f.path("properties").path("extras").path("tollways");
        if (!tw.isMissingNode()) {
            toll = false;
            for (JsonNode s : tw.path("summary")) {
                if (s.path("value").asInt() == 1) { toll = true; tollMeters += (int) s.path("distance").asDouble(); }
            }
        }
        Route r = new Route((int) Math.round(summary.path("distance").asDouble()), (int) Math.round(summary.path("duration").asDouble()),
                geom, toll, tollMeters, profile.code);
        routeCache.put(ck, r);
        return r;
    }

    /** Matriz de durações (s) e distâncias (m) de uma origem para vários destinos. */
    public int[][] matrixFrom(Profile profile, double lat, double lon, List<double[]> targetsLatLon) {
        StringBuilder sb = new StringBuilder(profile.code).append(':').append(key(lat)).append(',').append(key(lon));
        for (double[] t : targetsLatLon) sb.append(';').append(key(t[0])).append(',').append(key(t[1]));
        int[][] cached = matrixCache.getIfPresent(sb.toString());
        if (cached != null) return cached;
        acquire("matrix");
        ObjectNode body = json.createObjectNode();
        ArrayNode locs = body.putArray("locations");
        locs.addArray().add(lon).add(lat);
        for (double[] t : targetsLatLon) locs.addArray().add(t[1]).add(t[0]);
        body.putArray("sources").add(0);
        ArrayNode dests = body.putArray("destinations");
        for (int i = 1; i <= targetsLatLon.size(); i++) dests.add(i);
        body.putArray("metrics").add("duration").add("distance");
        JsonNode res = post("/v2/matrix/" + profile.code, body);
        int n = targetsLatLon.size();
        int[][] out = new int[2][n];
        for (int i = 0; i < n; i++) {
            JsonNode d = res.path("durations").path(0).path(i), m = res.path("distances").path(0).path(i);
            out[0][i] = d.isNumber() ? (int) Math.round(d.asDouble()) : -1;
            out[1][i] = m.isNumber() ? (int) Math.round(m.asDouble()) : -1;
        }
        matrixCache.put(sb.toString(), out);
        return out;
    }

    public List<Place> autocomplete(String text, double[] bbox, double[] focus) {
        String q = "text=" + enc(text) + "&size=8&boundary.country=BR&layers=address,street,venue,neighbourhood,locality"
                + (bbox == null ? "" : "&boundary.rect.min_lon=" + bbox[0] + "&boundary.rect.min_lat=" + bbox[1]
                + "&boundary.rect.max_lon=" + bbox[2] + "&boundary.rect.max_lat=" + bbox[3])
                + (focus == null ? "" : "&focus.point.lon=" + focus[0] + "&focus.point.lat=" + focus[1]);
        return geocodeCall("/geocode/autocomplete?" + q);
    }

    public List<Place> reverse(double lat, double lon) {
        return geocodeCall("/geocode/reverse?point.lat=" + lat + "&point.lon=" + lon + "&size=1&layers=address,street,venue");
    }

    private List<Place> geocodeCall(String pathAndQuery) {
        List<Place> cached = geoCache.getIfPresent(pathAndQuery);
        if (cached != null) return cached;
        acquire("geocode");
        JsonNode res = get(pathAndQuery);
        List<Place> out = new ArrayList<>();
        for (JsonNode f : res.path("features")) {
            JsonNode p = f.path("properties"), c = f.path("geometry").path("coordinates");
            out.add(new Place(p.path("label").asString(""), p.path("name").asString(""), c.get(1).asDouble(), c.get(0).asDouble(),
                    p.path("layer").asString(""), p.path("locality").asString(p.path("county").asString("")), "openrouteservice"));
        }
        geoCache.put(pathAndQuery, out);
        return out;
    }

    private static String enc(String s) {
        return URLEncoder.encode(s, StandardCharsets.UTF_8);
    }

    private JsonNode post(String path, JsonNode body) {
        return send(HttpRequest.newBuilder(URI.create(cfg.baseUrl() + path))
                .header("Content-Type", "application/json").header("Accept", "application/json, application/geo+json")
                .POST(HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body))));
    }

    private JsonNode get(String pathAndQuery) {
        return send(HttpRequest.newBuilder(URI.create(cfg.baseUrl() + pathAndQuery)).header("Accept", "application/json").GET());
    }

    private JsonNode send(HttpRequest.Builder b) {
        HttpRequest req = b.header("Authorization", cfg.apiKey()).header("User-Agent", "MetriCK/1.0")
                .timeout(Duration.ofSeconds(cfg.timeoutSeconds())).build();
        try {
            HttpResponse<String> r = http.send(req, HttpResponse.BodyHandlers.ofString());
            if (r.statusCode() == 200) return json.readTree(r.body());
            metrics.inc("ors_error");
            String detail = "";
            try { detail = json.readTree(r.body()).path("error").path("message").asString(""); } catch (Exception ignored) { }
            log.warn("openrouteservice HTTP {} em {}: {}", r.statusCode(), req.uri().getPath(), detail);
            if (r.statusCode() == 404 || (r.statusCode() == 400 && detail.toLowerCase().contains("route")))
                throw new OrsUnavailable("NO_ROUTE", "Não foi encontrada rota viária para este trajeto neste perfil.");
            if (r.statusCode() == 429) throw new OrsUnavailable("QUOTA", "Limite do serviço de rotas atingido. Tente novamente mais tarde.");
            if (r.statusCode() == 401 || r.statusCode() == 403)
                throw new OrsUnavailable("AUTH", "Serviço de rotas recusou a credencial configurada.");
            throw new OrsUnavailable("UPSTREAM", "Serviço de rotas indisponível no momento.");
        } catch (OrsUnavailable e) {
            throw e;
        } catch (java.net.http.HttpTimeoutException e) {
            metrics.inc("ors_timeout");
            throw new OrsUnavailable("TIMEOUT", "Serviço de rotas não respondeu a tempo.");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new OrsUnavailable("UPSTREAM", "Consulta interrompida.");
        } catch (Exception e) {
            metrics.inc("ors_error");
            log.warn("Falha ao consultar openrouteservice: {}", e.toString());
            throw new OrsUnavailable("UPSTREAM", "Serviço de rotas indisponível no momento.");
        }
    }
}
