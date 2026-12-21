export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public retryable = false, public details?: Record<string, unknown>) {
    super(message);
  }
  static validation(m: string, details?: Record<string, unknown>) { return new ApiError(400, 'VALIDATION_ERROR', m, false, details); }
  static notFound(what: string) { return new ApiError(404, 'NOT_FOUND', `${what} não encontrado(a).`); }
  static outOfCoverage(m: string) { return new ApiError(422, 'OUT_OF_COVERAGE', m); }
  static rateLimited(m = 'Muitas consultas em pouco tempo. Aguarde alguns instantes e tente novamente.') { return new ApiError(429, 'RATE_LIMITED', m, true); }
  static unavailable(code: string, m: string) { return new ApiError(503, code, m, true); }
  static conflict(m: string) { return new ApiError(409, 'CONFLICT', m); }
  static unauthorized(m = 'Sessão ausente ou expirada. Entre novamente.') { return new ApiError(401, 'UNAUTHENTICATED', m); }
}
