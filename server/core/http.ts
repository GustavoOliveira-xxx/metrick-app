import { createHash, randomUUID } from 'node:crypto';
import { ApiError } from './errors.js';

export interface Ctx {
  method: string;
  path: string;
  params: Record<string, string>;
  query: URLSearchParams;
  headers: Headers;
  body: any;
  rawBody?: Uint8Array;
  ip: string;
  requestId: string;
  admin?: { id: number; username: string; displayName: string };
  token?: string;
}

export type Result = unknown | Response;
export type Handler = (ctx: Ctx) => Promise<Result> | Result;

interface Route { method: string; re: RegExp; keys: string[]; handler: Handler; admin: boolean }

export class Router {
  routes: Route[] = [];
  add(method: string, pattern: string, handler: Handler, admin = false) {
    const keys: string[] = [];
    const re = new RegExp('^' + pattern.replace(/:([a-zA-Z]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
    this.routes.push({ method, re, keys, handler, admin });
    return this;
  }
  get(p: string, h: Handler) { return this.add('GET', p, h); }
  post(p: string, h: Handler) { return this.add('POST', p, h); }
  match(method: string, path: string) {
    let pathMatched = false;
    for (const r of this.routes) {
      const m = r.re.exec(path);
      if (!m) continue;
      pathMatched = true;
      if (r.method !== method) continue;
      const params: Record<string, string> = {};
      r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
      return { route: r, params };
    }
    return pathMatched ? 'METHOD' : null;
  }
}

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });
}

export function clientKey(ctx: Ctx, op: string) {
  return op + ':' + createHash('sha256').update(ctx.ip).digest('hex').slice(0, 16);
}

export function sha256(s: string | Uint8Array) {
  return createHash('sha256').update(s).digest('hex');
}

export function newRequestId() {
  return randomUUID().slice(0, 8);
}

/** Limitação por janela deslizante em memória (por instância). */
const buckets = new Map<string, { tokens: number; last: number }>();
export function rateLimit(key: string, capacity: number, perMinute: number) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b) { b = { tokens: capacity, last: now }; buckets.set(key, b); }
  b.tokens = Math.min(capacity, b.tokens + ((now - b.last) / 60000) * perMinute);
  b.last = now;
  if (buckets.size > 50000) buckets.clear();
  if (b.tokens < 1) throw ApiError.rateLimited();
  b.tokens -= 1;
}

export function errorResponse(e: unknown, requestId: string): Response {
  if (e instanceof ApiError) {
    const h: Record<string, string> = { 'X-Request-Id': requestId };
    if (e.status === 429) h['Retry-After'] = '30';
    return json({ code: e.code, message: e.message, retryable: e.retryable, details: e.details ?? {}, requestId }, e.status, h);
  }
  console.error(`[${requestId}] erro interno`, e);
  return json({ code: 'INTERNAL_ERROR', message: 'Ocorreu um erro inesperado. Tente novamente em instantes.', retryable: true, details: {}, requestId }, 500,
    { 'X-Request-Id': requestId });
}
