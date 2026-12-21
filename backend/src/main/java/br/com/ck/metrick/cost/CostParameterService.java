package br.com.ck.metrick.cost;

import br.com.ck.metrick.common.ApiException;
import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

import java.time.Duration;
import java.time.LocalDate;
import java.util.*;

/**
 * Parâmetros de custo versionados (rascunho → publicado → aposentado). Somente versões PUBLICADAS e vigentes são usadas
 * nos cálculos públicos; nenhuma é criada automaticamente.
 */
@Service
public class CostParameterService {
    private final JdbcClient jdbc;
    private final ObjectMapper json;
    private final Cache<String, Optional<Param>> cache = Caffeine.newBuilder().expireAfterWrite(Duration.ofMinutes(5)).build();

    public CostParameterService(JdbcClient jdbc, ObjectMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    public record Param(long id, String methodCode, Long regionId, int version, Map<String, Object> params, String evidenceType, String source,
                        LocalDate validFrom, LocalDate validTo) {
        public Optional<Double> num(String k) {
            Object v = params.get(k);
            if (v instanceof Number n) return Optional.of(n.doubleValue());
            if (v instanceof String s && !s.isBlank()) try { return Optional.of(Double.parseDouble(s.replace(',', '.'))); } catch (Exception ignored) { }
            return Optional.empty();
        }
        public String label() {
            return methodCode + " v" + version;
        }
    }

    public Optional<Param> published(String method, Long regionId, LocalDate date) {
        String key = method + ":" + regionId + ":" + date;
        return cache.get(key, k -> jdbc.sql("""
                SELECT id, method_code, region_id, version, params::text AS params, evidence_type, source, valid_from, valid_to
                FROM cost_parameter_version
                WHERE method_code = :m AND status = 'PUBLISHED' AND (region_id = :r OR region_id IS NULL)
                  AND valid_from <= :d AND (valid_to IS NULL OR valid_to >= :d)
                ORDER BY (region_id IS NULL), version DESC LIMIT 1""")
                .param("m", method).param("r", regionId).param("d", date).query().listOfRows().stream().findFirst().map(this::map));
    }

    @SuppressWarnings("unchecked")
    private Param map(Map<String, Object> r) {
        return new Param(((Number) r.get("id")).longValue(), (String) r.get("method_code"),
                r.get("region_id") == null ? null : ((Number) r.get("region_id")).longValue(), ((Number) r.get("version")).intValue(),
                json.readValue((String) r.get("params"), Map.class), (String) r.get("evidence_type"), (String) r.get("source"),
                toDate(r.get("valid_from")), toDate(r.get("valid_to")));
    }

    private static LocalDate toDate(Object o) {
        if (o == null) return null;
        if (o instanceof java.sql.Date d) return d.toLocalDate();
        if (o instanceof LocalDate d) return d;
        return LocalDate.parse(o.toString());
    }

    public void invalidate() {
        cache.invalidateAll();
    }

    // ------------------------------------------------------------------ administração

    public List<Map<String, Object>> methods() {
        return jdbc.sql("SELECT code, mode, name, formula, unit, assumptions, limitations, enabled FROM cost_method ORDER BY code").query().listOfRows();
    }

    public List<Map<String, Object>> versions(String method) {
        return jdbc.sql("""
                SELECT v.id, v.method_code, v.region_id, r.name AS region_name, v.version, v.params::text AS params, v.evidence_type, v.source,
                  v.valid_from, v.valid_to, v.status, v.notes, v.created_at, v.published_at, u.username AS created_by
                FROM cost_parameter_version v LEFT JOIN region r ON r.id = v.region_id LEFT JOIN admin_user u ON u.id = v.created_by
                WHERE (CAST(:m AS text) IS NULL OR v.method_code = :m) ORDER BY v.method_code, v.version DESC""")
                .param("m", method).query().listOfRows();
    }

    public long createDraft(String method, Long regionId, Map<String, Object> params, String evidenceType, String source, LocalDate validFrom,
                            LocalDate validTo, String notes, Long adminId) {
        if (jdbc.sql("SELECT count(*) FROM cost_method WHERE code = :m").param("m", method).query(Integer.class).single() == 0)
            throw ApiException.validation("Método de custo inexistente.");
        if (source == null || source.isBlank()) throw ApiException.validation("Informe a fonte/evidência dos parâmetros.");
        if (!Set.of("OFFICIAL", "STUDY", "REFERENCE").contains(evidenceType)) throw ApiException.validation("Tipo de evidência inválido.");
        if (validTo != null && validTo.isBefore(validFrom)) throw ApiException.validation("Fim de vigência anterior ao início.");
        int next = jdbc.sql("SELECT COALESCE(MAX(version),0)+1 FROM cost_parameter_version WHERE method_code = :m AND COALESCE(region_id,0) = COALESCE(:r,0)")
                .param("m", method).param("r", regionId).query(Integer.class).single();
        return jdbc.sql("""
                INSERT INTO cost_parameter_version(method_code, region_id, version, params, evidence_type, source, valid_from, valid_to, status, notes, created_by)
                VALUES (:m, :r, :v, CAST(:p AS jsonb), :e, :s, :vf, :vt, 'DRAFT', :n, :a) RETURNING id""")
                .param("m", method).param("r", regionId).param("v", next).param("p", json.writeValueAsString(params)).param("e", evidenceType)
                .param("s", source).param("vf", validFrom).param("vt", validTo).param("n", notes).param("a", adminId)
                .query(Long.class).single();
    }

    public Map<String, Object> get(long id) {
        return jdbc.sql("SELECT id, method_code, region_id, version, params::text AS params, evidence_type, source, valid_from, valid_to, status, notes FROM cost_parameter_version WHERE id = :id")
                .param("id", id).query().listOfRows().stream().findFirst().orElseThrow(() -> ApiException.notFound("Versão de parâmetros"));
    }

    public Param asParam(long id) {
        return jdbc.sql("""
                SELECT id, method_code, region_id, version, params::text AS params, evidence_type, source, valid_from, valid_to
                FROM cost_parameter_version WHERE id = :id""").param("id", id).query().listOfRows().stream().findFirst().map(this::map)
                .orElseThrow(() -> ApiException.notFound("Versão de parâmetros"));
    }

    /** Publica: versões publicadas anteriores do mesmo método/região passam a valer até a véspera e são aposentadas. */
    @Transactional
    public void publish(long id) {
        Map<String, Object> v = get(id);
        if (!"DRAFT".equals(v.get("status"))) throw ApiException.conflict("Somente rascunhos podem ser publicados.");
        jdbc.sql("""
                UPDATE cost_parameter_version SET status = 'RETIRED', valid_to = GREATEST(valid_from, CAST(:vf AS date) - 1)
                WHERE method_code = :m AND COALESCE(region_id,0) = COALESCE(:r,0) AND status = 'PUBLISHED'""")
                .param("vf", v.get("valid_from")).param("m", v.get("method_code")).param("r", v.get("region_id")).update();
        jdbc.sql("UPDATE cost_parameter_version SET status = 'PUBLISHED', published_at = now() WHERE id = :id").param("id", id).update();
        invalidate();
    }

    public void retire(long id) {
        int n = jdbc.sql("UPDATE cost_parameter_version SET status = 'RETIRED', valid_to = COALESCE(valid_to, CURRENT_DATE) WHERE id = :id AND status IN ('PUBLISHED','DRAFT')")
                .param("id", id).update();
        if (n == 0) throw ApiException.conflict("Versão já aposentada ou inexistente.");
        invalidate();
    }
}
