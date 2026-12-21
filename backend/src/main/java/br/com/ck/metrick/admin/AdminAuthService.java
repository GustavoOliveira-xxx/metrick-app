package br.com.ck.metrick.admin;

import br.com.ck.metrick.common.ApiException;
import br.com.ck.metrick.common.ClientKeys;
import br.com.ck.metrick.config.MetrickProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.stereotype.Service;

import java.security.SecureRandom;
import java.time.OffsetDateTime;
import java.util.Base64;
import java.util.Map;
import java.util.Optional;

/**
 * Autenticação do painel: senha com BCrypt, sessão opaca (apenas o hash SHA-256 do token fica no banco),
 * bloqueio temporário após tentativas inválidas. O administrador inicial só é criado a partir de variáveis de ambiente.
 */
@Service
public class AdminAuthService {
    private static final Logger log = LoggerFactory.getLogger(AdminAuthService.class);
    private static final SecureRandom RANDOM = new SecureRandom();

    private final JdbcClient jdbc;
    private final MetrickProperties props;
    private final AuditService audit;
    private final BCryptPasswordEncoder encoder = new BCryptPasswordEncoder(12);
    private final String dummyHash;

    public AdminAuthService(JdbcClient jdbc, MetrickProperties props, AuditService audit) {
        this.jdbc = jdbc;
        this.props = props;
        this.audit = audit;
        this.dummyHash = encoder.encode("metrick-timing-equalizer-" + RANDOM.nextLong());
    }

    public record LoginResult(String token, OffsetDateTime expiresAt, AdminPrincipal admin) {}

    @EventListener(ApplicationReadyEvent.class)
    @Order(0)
    public void ensureInitialAdmin() {
        String user = props.admin().initialUsername(), pass = props.admin().initialPassword();
        int admins = jdbc.sql("SELECT count(*) FROM admin_user").query(Integer.class).single();
        if (admins > 0) return;
        if (user == null || user.isBlank() || pass == null || pass.isBlank()) {
            log.warn("Nenhum administrador cadastrado. Defina METRICK_ADMIN_USERNAME e METRICK_ADMIN_INITIAL_PASSWORD para criar o primeiro acesso.");
            return;
        }
        validatePasswordStrength(pass);
        jdbc.sql("INSERT INTO admin_user(username, display_name, password_hash) VALUES (:u, :d, :h)")
                .param("u", user.trim().toLowerCase()).param("d", user.trim()).param("h", encoder.encode(pass)).update();
        audit.log(null, "CREATE_INITIAL_ADMIN", "admin_user", user.trim().toLowerCase(), Map.of());
        log.info("Administrador inicial criado a partir das variáveis de ambiente (troque a senha no primeiro acesso).");
    }

    public static void validatePasswordStrength(String pass) {
        if (pass.length() < 12 || pass.chars().noneMatch(Character::isLetter) || pass.chars().noneMatch(Character::isDigit))
            throw new IllegalArgumentException("A senha do administrador deve ter ao menos 12 caracteres, com letras e números.");
    }

    public LoginResult login(String username, String password) {
        String u = username == null ? "" : username.trim().toLowerCase();
        Optional<Map<String, Object>> row = jdbc.sql("""
                SELECT id, username, display_name, password_hash, status, failed_attempts, locked_until FROM admin_user WHERE username = :u""")
                .param("u", u).query().listOfRows().stream().findFirst();
        if (row.isEmpty()) {
            encoder.matches(password == null ? "" : password, dummyHash);
            throw invalid();
        }
        Map<String, Object> r = row.get();
        long id = ((Number) r.get("id")).longValue();
        OffsetDateTime locked = (OffsetDateTime) r.get("locked_until");
        if (locked != null && locked.isAfter(OffsetDateTime.now())) {
            audit.log(id, "LOGIN_LOCKED", "admin_user", id, Map.of());
            throw new ApiException(HttpStatus.LOCKED, "ACCOUNT_LOCKED", "Acesso temporariamente bloqueado por tentativas inválidas. Tente mais tarde.");
        }
        if (!"ACTIVE".equals(r.get("status")) || !encoder.matches(password == null ? "" : password, (String) r.get("password_hash"))) {
            int fails = ((Number) r.get("failed_attempts")).intValue() + 1;
            boolean lock = fails >= props.admin().maxFailedAttempts();
            jdbc.sql("UPDATE admin_user SET failed_attempts = :f, locked_until = :l WHERE id = :id")
                    .param("f", lock ? 0 : fails).param("l", lock ? OffsetDateTime.now().plusMinutes(props.admin().lockMinutes()) : null)
                    .param("id", id).update();
            audit.log(id, lock ? "LOGIN_FAILED_LOCKED" : "LOGIN_FAILED", "admin_user", id, Map.of());
            throw invalid();
        }
        byte[] raw = new byte[32];
        RANDOM.nextBytes(raw);
        String token = Base64.getUrlEncoder().withoutPadding().encodeToString(raw);
        OffsetDateTime exp = OffsetDateTime.now().plusHours(props.admin().sessionHours());
        jdbc.sql("INSERT INTO admin_session(token_hash, admin_id, expires_at) VALUES (:h, :a, :e)")
                .param("h", ClientKeys.sha256(token)).param("a", id).param("e", exp).update();
        jdbc.sql("UPDATE admin_user SET failed_attempts = 0, locked_until = NULL, last_login_at = now() WHERE id = :id").param("id", id).update();
        audit.log(id, "LOGIN", "admin_user", id, Map.of());
        return new LoginResult(token, exp, new AdminPrincipal(id, (String) r.get("username"), (String) r.get("display_name")));
    }

    private static ApiException invalid() {
        return new ApiException(HttpStatus.UNAUTHORIZED, "INVALID_CREDENTIALS", "Usuário ou senha inválidos.");
    }

    public Optional<AdminPrincipal> resolve(String token) {
        if (token == null || token.length() < 20 || token.length() > 100) return Optional.empty();
        String h = ClientKeys.sha256(token);
        Optional<AdminPrincipal> p = jdbc.sql("""
                SELECT u.id, u.username, u.display_name FROM admin_session s JOIN admin_user u ON u.id = s.admin_id
                WHERE s.token_hash = :h AND s.expires_at > now() AND u.status = 'ACTIVE'""")
                .param("h", h).query((rs, i) -> new AdminPrincipal(rs.getLong(1), rs.getString(2), rs.getString(3))).optional();
        p.ifPresent(x -> jdbc.sql("UPDATE admin_session SET last_seen_at = now() WHERE token_hash = :h AND last_seen_at < now() - interval '1 minute'")
                .param("h", h).update());
        return p;
    }

    public void logout(String token) {
        if (token == null) return;
        jdbc.sql("DELETE FROM admin_session WHERE token_hash = :h").param("h", ClientKeys.sha256(token)).update();
        audit.log("LOGOUT", "admin_user", AuditService.currentId(), Map.of());
    }

    public void changePassword(long adminId, String current, String next) {
        String hash = jdbc.sql("SELECT password_hash FROM admin_user WHERE id = :id").param("id", adminId).query(String.class).single();
        if (!encoder.matches(current == null ? "" : current, hash)) throw invalid();
        try {
            validatePasswordStrength(next == null ? "" : next);
        } catch (IllegalArgumentException e) {
            throw ApiException.validation(e.getMessage());
        }
        jdbc.sql("UPDATE admin_user SET password_hash = :h WHERE id = :id").param("h", encoder.encode(next)).param("id", adminId).update();
        jdbc.sql("DELETE FROM admin_session WHERE admin_id = :id").param("id", adminId).update();
        audit.log(adminId, "CHANGE_PASSWORD", "admin_user", adminId, Map.of());
    }

    @Scheduled(fixedDelay = 3_600_000, initialDelay = 600_000)
    public void purgeExpired() {
        jdbc.sql("DELETE FROM admin_session WHERE expires_at < now()").update();
    }
}
