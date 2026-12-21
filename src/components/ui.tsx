import { type ReactNode } from 'react';
import { STATUS_HELP, STATUS_LABEL } from '../lib/format';
import { ApiFailure } from '../lib/api';

export function Wordmark() {
  return <span className="wordmark" aria-label="MetriCK"><span className="m">Metri</span><span className="ck">CK</span></span>;
}
export function StatusBadge({ status }: { status: string }) {
  const icon = status === 'OFFICIAL' ? '✓' : status === 'CALCULATED' ? '=' : status === 'OBSERVED' ? '◉' : status === 'ESTIMATED' || status === 'MIXED' ? '≈' : '!';
  return <span className={`badge ${status}`} title={STATUS_HELP[status]}><span aria-hidden="true">{icon}</span>{STATUS_LABEL[status] ?? status}</span>;
}
export function Spinner({ label = 'Carregando' }: { label?: string }) {
  return <span role="status" className="row"><span className="spinner" aria-hidden="true" /> <span>{label}…</span></span>;
}
export function ErrorBox({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  if (!error) return null;
  const e = error as ApiFailure;
  const msg = e?.message ?? 'Ocorreu um erro.';
  const kind = e?.status === 422 || e?.status === 429 ? 'warn' : 'err';
  return (
    <div className={`alert ${kind}`} role="alert">
      <p>{msg}</p>
      {e?.code === 'RATE_LIMITED' && <p className="small">Limite de uso gratuito por minuto atingido. Aguarde alguns segundos.</p>}
      {onRetry && (e?.retryable || e?.status === 0) && <button className="btn small" onClick={onRetry}>Tentar novamente</button>}
    </div>
  );
}
export function Empty({ children }: { children: ReactNode }) { return <div className="empty">{children}</div>; }
export function Section({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return <section className="card"><div className="row between"><h2>{title}</h2>{actions}</div>{children}</section>;
}
export function Field({ label, hint, children, id }: { label: string; hint?: string; children: ReactNode; id?: string }) {
  return <div className="field"><label htmlFor={id}>{label}</label>{children}{hint && <div className="hint">{hint}</div>}</div>;
}
export const Icon = {
  compare: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M4 7h13l-3-3M20 17H7l3 3" /></svg>,
  map: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2zM9 4v14M15 6v14" /></svg>,
  bus: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="4" y="3" width="16" height="14" rx="2" /><path d="M4 11h16M7 20v-3M17 20v-3" /></svg>,
  chart: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></svg>,
  star: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z" /></svg>,
  home: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M3 11 12 4l9 7v9H3z" /></svg>,
};
