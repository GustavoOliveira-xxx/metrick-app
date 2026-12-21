package br.com.ck.metrick.common;

import java.util.Map;

/** Corpo padrão de erro: code estável, mensagem pt-BR, retryable, detalhes não sensíveis e requestId. */
public record ApiError(String code, String message, boolean retryable, Map<String, Object> details, String requestId) {
}
