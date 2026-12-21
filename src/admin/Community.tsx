import { useState } from 'react';
import { Field } from '../components/ui';
import { adminApi, brl2, fmtD, fmtTs, Loading, toLocalInput, useAction, useAdmin } from './common';

const ST: Record<string, string> = { PENDING: 'Pendente', NEEDS_CHECK: 'Verificar', APPROVED: 'Aprovado', REJECTED: 'Rejeitado', RESOLVED: 'Corrigido' };
const TYPE: Record<string, string> = { ERROR_REPORT: 'Erro', SUGGESTION: 'Sugestão' };

/** Comunidade e avisos: fila de relatos e de observações de preço (nunca exibidas individualmente ao público) e avisos públicos. */
export function Community() {
  const [tab, setTab] = useState<'relatos' | 'precos' | 'avisos'>('relatos');
  return (
    <div>
      <h1>Comunidade e avisos</h1>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'relatos'} onClick={() => setTab('relatos')}>Relatos e sugestões</button>
        <button role="tab" aria-selected={tab === 'precos'} onClick={() => setTab('precos')}>Observações de preço</button>
        <button role="tab" aria-selected={tab === 'avisos'} onClick={() => setTab('avisos')}>Avisos públicos</button>
      </div>
      {tab === 'relatos' && <Contributions />}
      {tab === 'precos' && <Observations />}
      {tab === 'avisos' && <Notices />}
    </div>
  );
}

function Contributions() {
  const [status, setStatus] = useState('PENDING');
  const list = useAdmin<any[]>(`/contributions${status ? `?status=${status}` : ''}`);
  return (
    <>
      <Field label="Filtrar" id="cs"><select id="cs" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Todos</option>{Object.entries(ST).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
      <Loading error={list.error} loading={list.loading && !list.data}>
        {list.data?.length === 0 && <p className="small muted">Nada nesta fila.</p>}
        {list.data?.map((c) => <ContributionItem key={c.id} c={c} onDone={list.reload} />)}
      </Loading>
    </>
  );
}
function ContributionItem({ c, onDone }: { c: any; onDone: () => void }) {
  const act = useAction();
  const [reason, setReason] = useState('');
  const [change, setChange] = useState('');
  const [hist, setHist] = useState<any[] | null>(null);
  const decide = (decision: string) => act.run(() => adminApi.post(`/contributions/${c.id}/moderate`, { decision, reason: reason || null, publishedChange: change || null }), 'Decisão registrada.').then((r) => r && onDone());
  return (
    <section className="card" style={{ marginBottom: 10 }}>
      <div className="row between"><strong>{c.protocol} · {TYPE[c.type] ?? c.type} · {c.target_type}{c.target_ref ? `: ${c.target_ref}` : ''}</strong><span className="small muted">{ST[c.status]} · {fmtTs(c.created_at)}</span></div>
      <p style={{ whiteSpace: 'pre-wrap' }}>{c.message}</p>
      <div className="grid-2">
        <Field label="Motivo da decisão" id={'r' + c.id}><input id={'r' + c.id} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <Field label="Correção publicada (se houver)" id={'p' + c.id} hint="Ex.: tarifa da linha X atualizada em Transporte e tarifas."><input id={'p' + c.id} value={change} onChange={(e) => setChange(e.target.value)} /></Field>
      </div>
      {act.view}
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <button className="btn small primary" disabled={act.busy} onClick={() => decide('APPROVED')}>Aprovar</button>
        <button className="btn small" disabled={act.busy} onClick={() => decide('RESOLVED')}>Marcar corrigido</button>
        <button className="btn small" disabled={act.busy} onClick={() => decide('NEEDS_CHECK')}>Precisa verificar</button>
        <button className="btn small ghost" disabled={act.busy} onClick={() => decide('REJECTED')}>Rejeitar</button>
        <button className="btn small ghost" onClick={async () => setHist(await adminApi.get<any[]>(`/contributions/${c.id}/history`))}>Histórico</button>
      </div>
      {hist && <ul className="small">{hist.length ? hist.map((h, i) => <li key={i}>{fmtTs(h.created_at)} · {h.username}: {ST[h.decision] ?? h.decision}{h.reason ? ` (${h.reason})` : ''}{h.published_change ? ` · correção: ${h.published_change}` : ''}</li>) : <li>Sem decisões anteriores.</li>}</ul>}
    </section>
  );
}

function Observations() {
  const [status, setStatus] = useState('PENDING');
  const list = useAdmin<any[]>(`/observations${status ? `?status=${status}` : ''}`);
  const act = useAction();
  const decide = (id: number, decision: string) => act.run(() => adminApi.post(`/observations/${id}/moderate`, { decision }), 'Registrado.').then((r) => r && list.reload());
  return (
    <>
      <p className="small muted">Observações individuais são internas. Só entram no estudo após aprovação, e só modelos com amostra mínima e validação são publicados.</p>
      <Field label="Filtrar" id="os"><select id="os" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Todas</option>{['PENDING', 'NEEDS_CHECK', 'APPROVED', 'REJECTED'].map((k) => <option key={k} value={k}>{ST[k]}</option>)}</select></Field>
      {act.view}
      <Loading error={list.error} loading={list.loading && !list.data}>
        <div className="table-wrap"><table><thead><tr><th>Protocolo</th><th>Categoria</th><th>Tipo</th><th>Valor</th><th>km / min</th><th>R$/km</th><th>Data / hora</th><th>Zonas</th><th>Situação</th><th></th></tr></thead><tbody>
          {list.data?.map((o) => {
            const km = o.distance_m / 1000;
            return (
              <tr key={o.id}><td className="small">{o.protocol}</td><td>{o.category}</td><td>{o.kind === 'PAID' ? 'Pago' : 'Cotação'}{o.provider ? ` · ${o.provider}` : ''}</td><td>{brl2(o.amount)}</td>
                <td>{km.toFixed(1)} / {Math.round(o.duration_s / 60)}</td><td>{brl2(Number(o.amount) / km)}</td><td className="small">{fmtD(o.observed_date)} {o.hour_band}h</td>
                <td className="small">{o.origin_zone ?? '—'} → {o.destination_zone ?? '—'}</td><td>{ST[o.status]}{o.duplicate_of ? <div className="small muted">possível duplicata de #{o.duplicate_of}</div> : null}</td>
                <td className="row"><button className="btn small" onClick={() => decide(o.id, 'APPROVED')}>Aprovar</button><button className="btn small ghost" onClick={() => decide(o.id, 'REJECTED')}>Rejeitar</button></td></tr>
            );
          })}
        </tbody></table></div>
      </Loading>
    </>
  );
}

function Notices() {
  const list = useAdmin<any[]>('/notices');
  const regions = useAdmin<any[]>('/regions');
  const [edit, setEdit] = useState<any | null>(null);
  return (
    <>
      <button className="btn" onClick={() => setEdit({ title: '', body: '', severity: 'INFO', reason: '', routeExternalIds: '', startsAt: '', endsAt: '', active: true, regionId: '' })}>Novo aviso</button>
      {edit && <NoticeForm n={edit} regions={regions.data ?? []} onDone={() => { setEdit(null); list.reload(); }} />}
      <Loading error={list.error} loading={list.loading && !list.data}>
        {list.data?.map((n) => (
          <section key={n.id} className="card" style={{ marginTop: 10 }}>
            <div className="row between"><strong>{n.title}</strong><span className="small muted">{n.severity} · {n.active ? 'ativo' : 'inativo'} · {fmtTs(n.startsAt)} a {n.endsAt ? fmtTs(n.endsAt) : 'sem fim'}</span></div>
            <p className="small">{n.body}</p>
            {n.routeExternalIds?.length > 0 && <p className="small muted">Linhas: {n.routeExternalIds.join(', ')}</p>}
            <button className="btn small" onClick={() => setEdit({ ...n, routeExternalIds: (n.routeExternalIds ?? []).join(', '), startsAt: toLocalInput(n.startsAt), endsAt: toLocalInput(n.endsAt) })}>Editar</button>
          </section>
        ))}
      </Loading>
    </>
  );
}
function NoticeForm({ n, regions, onDone }: { n: any; regions: any[]; onDone: () => void }) {
  const [f, setF] = useState(n);
  const act = useAction();
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const toIso = (v: string) => (v ? new Date(v + ':00-03:00').toISOString() : null);
  return (
    <section className="card" style={{ marginTop: 10 }}>
      <h2>{f.id ? 'Editar aviso' : 'Novo aviso'}</h2>
      <Field label="Título" id="nt"><input id="nt" value={f.title} onChange={set('title')} maxLength={200} /></Field>
      <Field label="Texto" id="nb"><textarea id="nb" rows={4} value={f.body} onChange={set('body')} maxLength={4000} /></Field>
      <div className="grid-3">
        <Field label="Severidade" id="ns"><select id="ns" value={f.severity} onChange={set('severity')}><option value="INFO">Informativo</option><option value="WARNING">Atenção</option><option value="CRITICAL">Crítico</option></select></Field>
        <Field label="Motivo" id="nr"><input id="nr" value={f.reason ?? ''} onChange={set('reason')} placeholder="obra, greve, alteração…" /></Field>
        <Field label="Região" id="nrg"><select id="nrg" value={f.regionId ?? ''} onChange={set('regionId')}><option value="">Todas</option>{regions.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></Field>
        <Field label="Linhas afetadas (códigos, vírgula)" id="nl"><input id="nl" value={f.routeExternalIds} onChange={set('routeExternalIds')} /></Field>
        <Field label="Início (Brasília)" id="nsa"><input id="nsa" type="datetime-local" value={f.startsAt} onChange={set('startsAt')} /></Field>
        <Field label="Fim (Brasília)" id="nea"><input id="nea" type="datetime-local" value={f.endsAt} onChange={set('endsAt')} /></Field>
      </div>
      <label className="chip"><input type="checkbox" checked={f.active !== false} onChange={set('active')} /> Ativo</label>
      {act.view}
      <div className="row">
        <button className="btn primary" disabled={act.busy} onClick={() => act.run(() => adminApi.post(f.id ? `/notices/${f.id}` : '/notices', { ...f, regionId: f.regionId ? Number(f.regionId) : null, startsAt: toIso(f.startsAt), endsAt: toIso(f.endsAt) }),
          'Aviso salvo.').then((r) => r && onDone())}>Salvar</button>
        <button className="btn ghost" onClick={onDone}>Cancelar</button>
      </div>
    </section>
  );
}
