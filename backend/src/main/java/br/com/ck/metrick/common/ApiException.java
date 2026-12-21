package br.com.ck.metrick.common;

import org.springframework.http.HttpStatus;

import java.util.Map;

/** Erro de negócio com código estável e mensagem em pt-BR não técnica. */
public class ApiException extends RuntimeException {
    private final String code;
    private final HttpStatus status;
    private final boolean retryable;
    private final Map<String, Object> details;

    public ApiException(HttpStatus status, String code, String message, boolean retryable, Map<String, Object> details) {
        super(message);
        this.status = status;
        this.code = code;
        this.retryable = retryable;
        this.details = details == null ? Map.of() : details;
    }

    public ApiException(HttpStatus status, String code, String message) {
        this(status, code, message, false, null);
    }

    public static ApiException validation(String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, "VALIDATION_ERROR", message);
    }

    public static ApiException notFound(String what) {
        return new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", what + " não encontrado(a).");
    }

    public static ApiException outOfCoverage(String message) {
        return new ApiException(HttpStatus.UNPROCESSABLE_ENTITY, "OUT_OF_COVERAGE", message);
    }

    public static ApiException rateLimited(String message) {
        return new ApiException(HttpStatus.TOO_MANY_REQUESTS, "RATE_LIMITED", message, true, null);
    }

    public static ApiException unavailable(String code, String message) {
        return new ApiException(HttpStatus.SERVICE_UNAVAILABLE, code, message, true, null);
    }

    public static ApiException conflict(String message) {
        return new ApiException(HttpStatus.CONFLICT, "CONFLICT", message);
    }

    public String getCode() { return code; }
    public HttpStatus getStatus() { return status; }
    public boolean isRetryable() { return retryable; }
    public Map<String, Object> getDetails() { return details; }
}
