package br.com.ck.metrick.admin;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;

import java.util.List;
import java.util.Map;

/** Trilha de auditoria das ações administrativas. */
@Service
public class AuditService {
    private final JdbcClient jdbc;
    private final ObjectMapper json;

    public AuditService(JdbcClient jdbc, ObjectMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    public static AdminPrincipal current() {
        Authentication a = SecurityContextHolder.getContext().getAuthentication();
        return a != null && a.getPrincipal() instanceof AdminPrincipal p ? p : null;
    }

    public static Long currentId() {
        AdminPrincipal p = current();
        return p == null ? null : p.id();
    }

    public void log(String action, String entity, Object entityId, Map<String, ?> details) {
        log(currentId(), action, entity, entityId, details);
    }

    public void log(Long adminId, String action, String entity, Object entityId, Map<String, ?> details) {
        jdbc.sql("INSERT INTO admin_audit(admin_id, action, entity, entity_id, details) VALUES (:a, :ac, :e, :id, CAST(:d AS jsonb))")
                .param("a", adminId).param("ac", action).param("e", entity).param("id", entityId == null ? null : String.valueOf(entityId))
                .param("d", json.writeValueAsString(details == null ? Map.of() : details)).update();
    }

    public List<Map<String, Object>> recent(String entity, int limit) {
        return jdbc.sql("""
                SELECT a.id, a.action, a.entity, a.entity_id, a.details::text AS details, a.created_at, u.username
                FROM admin_audit a LEFT JOIN admin_user u ON u.id = a.admin_id
                WHERE (CAST(:e AS text) IS NULL OR a.entity = :e) ORDER BY a.id DESC LIMIT :l""")
                .param("e", entity).param("l", Math.min(Math.max(limit, 1), 500)).query().listOfRows();
    }
}
