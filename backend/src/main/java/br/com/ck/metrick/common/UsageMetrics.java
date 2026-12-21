package br.com.ck.metrick.common;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.time.LocalDate;
import java.time.ZoneId;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;

/** Contadores diários agregados (sem dados pessoais). Gravados no banco a cada minuto. */
@Component
public class UsageMetrics {
    private static final ZoneId TZ = ZoneId.of("America/Sao_Paulo");
    private final Map<String, AtomicLong> pending = new ConcurrentHashMap<>();
    private final JdbcClient jdbc;

    public UsageMetrics(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    public void inc(String metric) {
        pending.computeIfAbsent(metric, k -> new AtomicLong()).incrementAndGet();
    }

    @Scheduled(fixedDelay = 60_000)
    public void flush() {
        if (pending.isEmpty()) return;
        Map<String, Long> snap = new HashMap<>();
        pending.forEach((k, v) -> {
            long n = v.getAndSet(0);
            if (n > 0) snap.put(k, n);
        });
        LocalDate day = LocalDate.now(TZ);
        snap.forEach((k, n) -> jdbc.sql("""
                INSERT INTO usage_metric(day, metric, count) VALUES (:d, :m, :n)
                ON CONFLICT (day, metric) DO UPDATE SET count = usage_metric.count + EXCLUDED.count""")
                .param("d", day).param("m", k).param("n", n).update());
    }
}
