package br.com.ck.metrick.jobs;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;

import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Function;

/** Tarefas administrativas assíncronas (importações, atualizações e recálculos) com registro em admin_job. */
@Service
public class JobService {
    private static final Logger log = LoggerFactory.getLogger(JobService.class);
    private final JdbcClient jdbc;
    private final ObjectMapper json;
    /** Execução serial: em 512 MB de memória, duas importações pesadas simultâneas seriam arriscadas. */
    private final ExecutorService executor = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "metrick-jobs");
        t.setDaemon(true);
        return t;
    });

    public JobService(JdbcClient jdbc, ObjectMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    public interface Progress {
        void update(String message);
    }

    public long submit(String kind, Long adminId, Function<Progress, Map<String, Object>> work) {
        long id = jdbc.sql("INSERT INTO admin_job(kind, started_by, progress) VALUES (:k, :a, 'Na fila') RETURNING id")
                .param("k", kind).param("a", adminId).query(Long.class).single();
        executor.submit(() -> run(id, kind, work));
        return id;
    }

    private void run(long id, String kind, Function<Progress, Map<String, Object>> work) {
        try {
            Map<String, Object> result = work.apply(msg -> jdbc.sql("UPDATE admin_job SET progress = :p WHERE id = :id")
                    .param("p", msg).param("id", id).update());
            jdbc.sql("UPDATE admin_job SET status = 'SUCCEEDED', result = CAST(:r AS jsonb), finished_at = now(), progress = 'Concluído' WHERE id = :id")
                    .param("r", json.writeValueAsString(result == null ? Map.of() : result)).param("id", id).update();
        } catch (Throwable e) {
            log.error("Tarefa {} ({}) falhou", id, kind, e);
            jdbc.sql("UPDATE admin_job SET status = 'FAILED', error = :e, finished_at = now() WHERE id = :id")
                    .param("e", String.valueOf(e.getMessage())).param("id", id).update();
        }
    }

    public boolean running(String kind) {
        return jdbc.sql("SELECT count(*) FROM admin_job WHERE kind = :k AND status = 'RUNNING' AND started_at > now() - interval '2 hours'")
                .param("k", kind).query(Integer.class).single() > 0;
    }

    public List<Map<String, Object>> recent() {
        return jdbc.sql("""
                SELECT id, kind, status, progress, result::text AS result, error, started_at, finished_at
                FROM admin_job ORDER BY id DESC LIMIT 50""").query().listOfRows();
    }

    public Map<String, Object> get(long id) {
        return jdbc.sql("SELECT id, kind, status, progress, result::text AS result, error, started_at, finished_at FROM admin_job WHERE id = :id")
                .param("id", id).query().singleRow();
    }

    /** Ao iniciar, tarefas interrompidas por reinício são marcadas como falhas. */
    public void failInterrupted() {
        jdbc.sql("UPDATE admin_job SET status = 'FAILED', error = 'Interrompida por reinício do serviço', finished_at = now() WHERE status = 'RUNNING'").update();
    }
}
