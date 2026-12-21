/** Cliente da API pública e administrativa. Nenhuma chave ou segredo no cliente. */
export class ApiFailure extends Error {
  constructor(public status: number, public code: string, message: string, public retryable = false, public details: any = {}) { super(message); }
}
const BASE = '/api/v1';

async function request<T>(method: string, path: string, body?: unknown, token?: string | null, signal?: AbortSignal): Promise<T> {
  let r: Response;
  try {
    r = await fetch(BASE + path, { method, signal, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch (e: any) {
    if (e?.name === 'AbortError') throw e;
    throw new ApiFailure(0, 'NETWORK', navigator.onLine ? 'Não foi possível falar com o servidor. Tente novamente.' : 'Você está sem conexão. Novos cálculos exigem internet.', true);
  }
  const text = await r.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* resposta não JSON */ }
  if (!r.ok) throw new ApiFailure(r.status, data?.code ?? 'HTTP_' + r.status, data?.message ?? `Erro ${r.status}`, data?.retryable ?? r.status >= 500, data?.details ?? {});
  return data as T;
}

export const api = {
  get: <T>(p: string, signal?: AbortSignal) => request<T>('GET', p, undefined, null, signal),
  post: <T>(p: string, b: unknown, signal?: AbortSignal) => request<T>('POST', p, b, null, signal),
};

const TOKEN_KEY = 'metrick.admin.token';
export const adminToken = { get: () => sessionStorage.getItem(TOKEN_KEY), set: (t: string) => sessionStorage.setItem(TOKEN_KEY, t), clear: () => sessionStorage.removeItem(TOKEN_KEY) };
export const adminApi = {
  get: <T>(p: string) => request<T>('GET', '/admin' + p, undefined, adminToken.get()),
  post: <T>(p: string, b: unknown = {}) => request<T>('POST', '/admin' + p, b, adminToken.get()),
};
