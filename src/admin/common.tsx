import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { adminApi, adminToken, ApiFailure } from '../lib/api';
import { ErrorBox, Spinner } from '../components/ui';

/** Carrega um recurso administrativo; 401 encerra a sessão. */
export function useAdmin<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const reload = useCallback(async () => {
    if (!path) return;
    setLoading(true); setError(null);
    try { setData(await adminApi.get<T>(path)); } catch (e) { handle401(e); setError(e); } finally { setLoading(false); }
  }, [path]);
  useEffect(() => { reload(); }, [reload]);
  return { data, error, loading, reload, setData };
}
export function handle401(e: unknown) {
  if (e instanceof ApiFailure && e.status === 401) { adminToken.clear(); window.dispatchEvent(new CustomEvent('metrick:admin-logout')); }
}
/** Executa uma ação com confirmação opcional, mostrando resultado ou erro. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);
  async function run<T>(fn: () => Promise<T>, ok?: string | ((r: T) => string), confirmText?: string): Promise<T | undefined> {
    if (confirmText && !confirm(confirmText)) return;
    setBusy(true); setError(null); setMsg(null);
    try { const r = await fn(); if (ok) setMsg(typeof ok === 'function' ? ok(r) : ok); return r; } catch (e) { handle401(e); setError(e); } finally { setBusy(false); }
  }
  const view = <>{msg && <div className="alert ok" role="status">{msg}</div>}<ErrorBox error={error} /></>;
  return { busy, run, view, setMsg };
}
export function Loading({ error, loading, children }: { error: unknown; loading: boolean; children: ReactNode }) {
  if (error) return <ErrorBox error={error} />;
  if (loading) return <Spinner />;
  return <>{children}</>;
}
export const fmtTs = (v: any) => (v ? new Date(v).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '—');
export const fmtD = (v: any) => (v ? String(v).slice(0, 10).split('-').reverse().join('/') : '—');
export const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
export const brl2 = (v: any) => (v == null ? '—' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
export function Json({ v }: { v: unknown }) { return <pre className="small" style={{ whiteSpace: 'pre-wrap', margin: 0, maxHeight: 220, overflow: 'auto' }}>{JSON.stringify(v, null, 2)}</pre>; }
export { adminApi };
/** ISO (UTC) para valor de <input type="datetime-local"> no horário de Brasília. */
export const toLocalInput = (iso: any) => (iso ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)).replace(' ', 'T') : '');
