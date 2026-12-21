package br.com.ck.metrick.catalog;

import br.com.ck.metrick.common.ApiException;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/** Versões de datasets: importadas como PENDING/VALIDATED, ativadas explicitamente; histórico preservado. */
@Service
public class DatasetService {
    private final JdbcClient jdbc;
    private final ObjectMapper json;

    public DatasetService(JdbcClient jdbc, ObjectMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    public long sourceId(String code) {
        return jdbc.sql("SELECT id FROM data_source WHERE code = :c").param("c", code).query(Long.class).optional()
                .orElseThrow(() -> ApiException.notFound("Fonte " + code));
    }

    public Optional<Long> findByChecksum(String sourceCode, String kind, String checksum, Long regionId) {
        return findByChecksum(sourceCode, kind, "", checksum, regionId);
    }

    public Optional<Long> findByChecksum(String sourceCode, String kind, String subject, String checksum, Long regionId) {
        return jdbc.sql("""
                SELECT dv.id FROM dataset_version dv JOIN data_source s ON s.id = dv.source_id
                WHERE s.code = :s AND dv.kind = :k AND dv.subject = :sub AND dv.checksum = :c AND COALESCE(dv.region_id,0) = COALESCE(:r,0)
                  AND dv.status <> 'REJECTED'""")
                .param("s", sourceCode).param("k", kind).param("sub", subject).param("c", checksum).param("r", regionId)
                .query(Long.class).optional();
    }

    public record NewVersion(String sourceCode, Long regionId, String kind, String label, String checksum,
                             OffsetDateTime collectedAt, LocalDate validFrom, LocalDate validTo, String sourceUrl,
                             Map<String, Object> coverage, Map<String, Object> stats, List<String> warnings,
                             List<String> errors, byte[] payload, Long createdBy, String subject) {
        public NewVersion(String sourceCode, Long regionId, String kind, String label, String checksum,
                          OffsetDateTime collectedAt, LocalDate validFrom, LocalDate validTo, String sourceUrl,
                          Map<String, Object> coverage, Map<String, Object> stats, List<String> warnings,
                          List<String> errors, byte[] payload, Long createdBy) {
            this(sourceCode, regionId, kind, label, checksum, collectedAt, validFrom, validTo, sourceUrl, coverage, stats, warnings,
                    errors, payload, createdBy, "");
        }
    }

    public long create(NewVersion v) {
        String status = v.errors() == null || v.errors().isEmpty() ? "VALIDATED" : "REJECTED";
        return jdbc.sql("""
                INSERT INTO dataset_version(source_id, region_id, kind, subject, version_label, checksum, collected_at, valid_from, valid_to,
                  status, coverage, stats, warnings, errors, source_url, payload, created_by)
                VALUES (:src, :reg, :kind, :subject, :label, :ck, :col, :vf, :vt, :st, CAST(:cov AS jsonb), CAST(:stats AS jsonb),
                  CAST(:w AS jsonb), CAST(:e AS jsonb), :url, :payload, :by)
                RETURNING id""")
                .param("src", sourceId(v.sourceCode())).param("reg", v.regionId()).param("kind", v.kind()).param("subject", v.subject() == null ? "" : v.subject())
                .param("label", v.label()).param("ck", v.checksum()).param("col", v.collectedAt())
                .param("vf", v.validFrom()).param("vt", v.validTo()).param("st", status)
                .param("cov", write(v.coverage() == null ? Map.of() : v.coverage()))
                .param("stats", write(v.stats() == null ? Map.of() : v.stats()))
                .param("w", write(v.warnings() == null ? List.of() : v.warnings()))
                .param("e", write(v.errors() == null ? List.of() : v.errors()))
                .param("url", v.sourceUrl()).param("payload", v.payload()).param("by", v.createdBy())
                .query(Long.class).single();
    }

    public void updateStats(long id, Map<String, Object> stats, List<String> warnings) {
        jdbc.sql("UPDATE dataset_version SET stats = CAST(:s AS jsonb), warnings = CAST(:w AS jsonb) WHERE id = :id")
                .param("s", write(stats)).param("w", write(warnings)).param("id", id).update();
    }

    public void reject(long id, List<String> errors) {
        jdbc.sql("UPDATE dataset_version SET status = 'REJECTED', errors = CAST(:e AS jsonb) WHERE id = :id AND status <> 'ACTIVE'")
                .param("e", write(errors)).param("id", id).update();
    }

    /** Ativa a versão e marca como SUPERSEDED a anterior do mesmo tipo/fonte/recorte, na mesma transação. */
    @Transactional
    public void activate(long id) {
        Map<String, Object> row = jdbc.sql("SELECT kind, source_id, region_id, subject, status FROM dataset_version WHERE id = :id")
                .param("id", id).query().singleRow();
        String status = (String) row.get("status");
        if ("REJECTED".equals(status)) throw ApiException.conflict("Versão rejeitada não pode ser ativada.");
        if ("ACTIVE".equals(status)) return;
        jdbc.sql("""
                UPDATE dataset_version SET status = 'SUPERSEDED'
                WHERE status = 'ACTIVE' AND kind = :k AND source_id = :s AND subject = :sub AND COALESCE(region_id,0) = COALESCE(:r,0)""")
                .param("sub", row.get("subject")).param("k", row.get("kind")).param("s", row.get("source_id")).param("r", row.get("region_id")).update();
        jdbc.sql("UPDATE dataset_version SET status = 'ACTIVE', activated_at = now() WHERE id = :id").param("id", id).update();
    }

    public Optional<Long> activeId(String kind, String sourceCode, Long regionId) {
        return jdbc.sql("""
                SELECT dv.id FROM dataset_version dv JOIN data_source s ON s.id = dv.source_id
                WHERE dv.kind = :k AND s.code = :s AND COALESCE(dv.region_id,0) = COALESCE(:r,0) AND dv.status = 'ACTIVE'""")
                .param("k", kind).param("s", sourceCode).param("r", regionId).query(Long.class).optional();
    }

    public List<Long> activeIds(String kind) {
        return jdbc.sql("SELECT id FROM dataset_version WHERE kind = :k AND status = 'ACTIVE' ORDER BY id")
                .param("k", kind).query(Long.class).list();
    }

    public byte[] payload(long id) {
        return jdbc.sql("SELECT payload FROM dataset_version WHERE id = :id").param("id", id).query(byte[].class).single();
    }

    public List<Map<String, Object>> list(String kind) {
        return jdbc.sql("""
                SELECT dv.id, s.code AS source_code, s.name AS source_name, s.license, s.attribution, dv.region_id, dv.kind,
                  dv.subject, dv.version_label, dv.checksum, dv.collected_at, dv.imported_at, dv.valid_from, dv.valid_to, dv.status,
                  dv.coverage::text AS coverage, dv.stats::text AS stats, dv.warnings::text AS warnings, dv.errors::text AS errors,
                  dv.source_url, dv.activated_at, octet_length(dv.payload) AS payload_bytes
                FROM dataset_version dv JOIN data_source s ON s.id = dv.source_id
                WHERE (:k IS NULL OR dv.kind = :k) ORDER BY dv.imported_at DESC, dv.id DESC LIMIT 200""")
                .param("k", kind).query().listOfRows();
    }

    private String write(Object o) {
        return json.writeValueAsString(o);
    }
}
