package br.com.ck.metrick.common;

import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import org.springframework.stereotype.Component;

import java.time.Duration;

/**
 * Limitação de abuso por chave (ex.: IP + operação) com balde de fichas em memória.
 * Os IPs não são persistidos nem registrados; as chaves expiram após 10 minutos sem uso.
 */
@Component
public class RateLimiter {
    private static final class Bucket {
        double tokens;
        long last;
    }

    private final Cache<String, Bucket> buckets = Caffeine.newBuilder()
            .expireAfterAccess(Duration.ofMinutes(10)).maximumSize(50_000).build();

    /** @return true se permitido. capacity fichas, recarga de refillPerMinute por minuto. */
    public synchronized boolean tryAcquire(String key, int capacity, double refillPerMinute) {
        long now = System.nanoTime();
        Bucket b = buckets.get(key, k -> {
            Bucket nb = new Bucket();
            nb.tokens = capacity;
            nb.last = now;
            return nb;
        });
        double minutes = (now - b.last) / 60e9;
        b.tokens = Math.min(capacity, b.tokens + minutes * refillPerMinute);
        b.last = now;
        if (b.tokens >= 1) {
            b.tokens -= 1;
            return true;
        }
        return false;
    }

    public void check(String key, int capacity, double refillPerMinute) {
        if (!tryAcquire(key, capacity, refillPerMinute)) {
            throw ApiException.rateLimited("Muitas consultas em pouco tempo. Aguarde alguns instantes e tente novamente.");
        }
    }
}
