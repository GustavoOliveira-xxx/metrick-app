package br.com.ck.metrick.community;

import br.com.ck.metrick.common.ApiException;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

import java.time.OffsetDateTime;
import java.util.*;

/** Avisos públicos publicados pela administração (interdições, mudanças de itinerário, indisponibilidades). */
@Service
public class NoticeService {
    private final JdbcClient jdbc;

    public NoticeService(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    private static final String COLS = """
            n.id, n.title, n.body, n.severity, n.reason, n.route_external_ids, n.starts_at, n.ends_at, n.active, n.updated_at, r.code AS region_code""";

    public List<Map<String, Object>> active(String regionCode) {
        return jdbc.sql("SELECT " + COLS + """
                 FROM public_notice n LEFT JOIN region r ON r.id = n.region_id
                WHERE n.active AND n.starts_at <= now() AND (n.ends_at IS NULL OR n.ends_at > now())
                  AND (CAST(:r AS text) IS NULL OR r.code = :r OR n.region_id IS NULL)
                ORDER BY CASE n.severity WHEN 'CRITICAL' THEN 0 WHEN 'WARNING' THEN 1 ELSE 2 END, n.starts_at DESC""")
                .param("r", regionCode).query().listOfRows().stream().map(NoticeService::normalize).toList();
    }

    public List<Map<String, Object>> forRoutes(Collection<String> routeIds, String regionCode) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> n : active(regionCode)) {
            @SuppressWarnings("unchecked") List<String> rs = (List<String>) n.get("routeExternalIds");
            if (rs.isEmpty() || routeIds.stream().anyMatch(rs::contains)) out.add(n);
        }
        return out;
    }

    private static Map<String, Object> normalize(Map<String, Object> row) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", row.get("id"));
        m.put("title", row.get("title"));
        m.put("body", row.get("body"));
        m.put("severity", row.get("severity"));
        m.put("reason", row.get("reason"));
        Object arr = row.get("route_external_ids");
        List<String> routes = new ArrayList<>();
        try {
            if (arr instanceof java.sql.Array a) routes.addAll(Arrays.asList((String[]) a.getArray()));
            else if (arr instanceof String[] s) routes.addAll(Arrays.asList(s));
        } catch (Exception ignored) { }
        m.put("routeExternalIds", routes);
        m.put("startsAt", row.get("starts_at"));
        m.put("endsAt", row.get("ends_at"));
        m.put("active", row.get("active"));
        m.put("updatedAt", row.get("updated_at"));
        m.put("regionCode", row.get("region_code"));
        return m;
    }

    public List<Map<String, Object>> all() {
        return jdbc.sql("SELECT " + COLS + " FROM public_notice n LEFT JOIN region r ON r.id = n.region_id ORDER BY n.id DESC LIMIT 300")
                .query().listOfRows().stream().map(NoticeService::normalize).toList();
    }

    public long save(Long id, Long regionId, String title, String body, String severity, String reason, List<String> routes, OffsetDateTime startsAt,
                     OffsetDateTime endsAt, boolean active, Long adminId) {
        if (title == null || title.isBlank() || body == null || body.isBlank()) throw ApiException.validation("Título e texto são obrigatórios.");
        if (!Set.of("INFO", "WARNING", "CRITICAL").contains(severity)) throw ApiException.validation("Severidade inválida.");
        if (endsAt != null && startsAt != null && endsAt.isBefore(startsAt)) throw ApiException.validation("Fim anterior ao início.");
        String[] rs = routes == null ? new String[0] : routes.stream().map(String::trim).filter(s -> !s.isEmpty()).distinct().toArray(String[]::new);
        if (id == null) {
            return jdbc.sql("""
                    INSERT INTO public_notice(region_id, title, body, severity, reason, route_external_ids, starts_at, ends_at, active, created_by)
                    VALUES (:r, :t, :b, :s, :re, :routes, COALESCE(:st, now()), :en, :a, :by) RETURNING id""")
                    .param("r", regionId).param("t", title.trim()).param("b", body.trim()).param("s", severity).param("re", reason).param("routes", rs)
                    .param("st", startsAt).param("en", endsAt).param("a", active).param("by", adminId).query(Long.class).single();
        }
        int n = jdbc.sql("""
                UPDATE public_notice SET region_id = :r, title = :t, body = :b, severity = :s, reason = :re, route_external_ids = :routes,
                  starts_at = COALESCE(:st, starts_at), ends_at = :en, active = :a, updated_at = now() WHERE id = :id""")
                .param("r", regionId).param("t", title.trim()).param("b", body.trim()).param("s", severity).param("re", reason).param("routes", rs)
                .param("st", startsAt).param("en", endsAt).param("a", active).param("id", id).update();
        if (n == 0) throw ApiException.notFound("Aviso");
        return id;
    }
}
