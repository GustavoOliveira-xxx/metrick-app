import { useState } from 'react';
import { Field } from '../components/ui';
import { adminApi, brl2, fmtD, Loading, today, useAction, useAdmin } from './common';

const PAY: Record<string, string> = { ANY: 'Qualquer', CARD: 'Cartão', VALE_TRANSPORTE: 'Vale-transporte', CASH: 'Dinheiro' };
const ORIGIN: Record<string, string> = { OFFICIAL_IMPORT: 'Oficial (importada)', OFFICIAL_MANUAL: 'Oficial (cadastro)', GTFS: 'GTFS' };

/** Transporte e tarifas: linhas importadas, divergências GTFS × oficial, tarifas e regras de integração com evidência. */
export function Fares() {
  const routes = useAdmin<any[]>('/transit/routes');
  const fares = useAdmin<{ products: any[]; rules: any[] }>('/fares');
  const act = useAction();
  const [tab, setTab] = useState<'linhas' | 'tarifas' | 'integracoes'>('linhas');
  const [onlyDisc, setOnlyDisc] = useState(false);
  const [showRetired, setShowRetired] = useState(false);
  const retire = (kind: 'products' | 'rules', id: number) => act.run(() => adminApi.post(`/fares/${kind}/${id}/retire`), 'Aposentado. O histórico permanece.', 'Aposentar este registro? Ele deixa de valer a partir de hoje.').then((r) => r && fares.reload());
  return (
    <div>
      <h1>Transporte</h1>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'linhas'} onClick={() => setTab('linhas')}>Linhas</button>
        <button role="tab" aria-selected={tab === 'tarifas'} onClick={() => setTab('tarifas')}>Tarifas</button>
        <button role="tab" aria-selected={tab === 'integracoes'} onClick={() => setTab('integracoes')}>Integrações</button>
      </div>
      {act.view}
      {tab === 'linhas' && (
        <Loading error={routes.error} loading={routes.loading && !routes.data}>
          <label className="chip"><input type="checkbox" checked={onlyDisc} onChange={(e) => setOnlyDisc(e.target.checked)} /> Só divergências</label>
          <p className="small muted">Linhas vêm do GTFS publicado com o código (ARTESP). A tarifa oficial prevalece sobre a do GTFS; divergências são sinalizadas ao visitante.</p>
          <div className="table-wrap"><table><thead><tr><th>Linha</th><th>Nome</th><th>Piloto</th><th>GTFS</th><th>Oficial</th><th>Origem</th></tr></thead><tbody>
            {routes.data?.filter((r) => !onlyDisc || r.discrepancy).map((r) => (
              <tr key={r.id} style={r.discrepancy ? { background: 'var(--warn-bg)' } : undefined}><td>{r.shortName}</td><td className="small">{r.longName}</td><td>{r.servesPilot ? 'sim' : ''}</td>
                <td>{brl2(r.gtfsFare)}</td><td>{brl2(r.officialFare)}</td><td className="small">{ORIGIN[r.officialOrigin] ?? r.officialOrigin ?? 'sem tarifa oficial'}{r.discrepancy ? ' · divergente' : ''}</td></tr>
            ))}
          </tbody></table></div>
        </Loading>
      )}
      {tab === 'tarifas' && (
        <Loading error={fares.error} loading={fares.loading && !fares.data}>
          <NewFare onSaved={fares.reload} />
          <label className="chip"><input type="checkbox" checked={showRetired} onChange={(e) => setShowRetired(e.target.checked)} /> Mostrar aposentadas (histórico)</label>
          <div className="table-wrap"><table><thead><tr><th>Rede</th><th>Linha</th><th>Nome</th><th>Valor</th><th>Pagamento</th><th>Vigência</th><th>Origem</th><th>Situação</th><th></th></tr></thead><tbody>
            {fares.data?.products.filter((p) => showRetired || p.status === 'ACTIVE').map((p) => (
              <tr key={p.id}><td>{p.network}</td><td>{p.route_external_id ?? 'geral'}</td><td className="small">{p.name}</td><td>{brl2(p.amount)}</td><td>{PAY[p.payment_condition] ?? p.payment_condition}</td>
                <td className="small">{fmtD(p.valid_from)} a {p.valid_to ? fmtD(p.valid_to) : 'atual'}</td><td className="small" title={p.evidence ?? ''}>{ORIGIN[p.origin] ?? p.origin}{p.source_url && <> · <a href={p.source_url} target="_blank" rel="noopener noreferrer">fonte</a></>}</td>
                <td>{p.status}</td><td>{p.status === 'ACTIVE' && <button className="btn small ghost" onClick={() => retire('products', p.id)}>Aposentar</button>}</td></tr>
            ))}
          </tbody></table></div>
        </Loading>
      )}
      {tab === 'integracoes' && (
        <Loading error={fares.error} loading={fares.loading && !fares.data}>
          <NewRule onSaved={fares.reload} />
          <label className="chip"><input type="checkbox" checked={showRetired} onChange={(e) => setShowRetired(e.target.checked)} /> Mostrar aposentadas</label>
          <div className="table-wrap"><table><thead><tr><th>Primeiro trecho</th><th>Segundo trecho</th><th>Total</th><th>Pagamento</th><th>Janela</th><th>Vigência</th><th>Origem</th><th></th></tr></thead><tbody>
            {fares.data?.rules.filter((r) => showRetired || r.status === 'ACTIVE').map((r) => (
              <tr key={r.id}><td className="small">{r.first_kind} {r.first_ref ?? ''}</td><td className="small">{r.second_kind} {r.second_ref ?? ''}{r.label ? ` (${r.label})` : ''}</td><td>{brl2(r.total_amount)}</td>
                <td>{PAY[r.payment_condition] ?? r.payment_condition}</td><td>{r.window_minutes ? `${r.window_minutes} min` : 'não publicada'}</td><td className="small">{fmtD(r.valid_from)} a {r.valid_to ? fmtD(r.valid_to) : 'atual'}</td>
                <td className="small">{ORIGIN[r.origin] ?? r.origin} · {r.status}</td><td>{r.status === 'ACTIVE' && <button className="btn small ghost" onClick={() => retire('rules', r.id)}>Aposentar</button>}</td></tr>
            ))}
          </tbody></table></div>
        </Loading>
      )}
    </div>
  );
}

function NewFare({ onSaved }: { onSaved: () => void }) {
  const act = useAction();
  const [f, setF] = useState({ network: 'MUNICIPAL', route: '', name: '', operator: '', amount: '', paymentCondition: 'ANY', validFrom: today(), validTo: '', sourceUrl: '', evidence: '' });
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  return (
    <details className="card" style={{ marginBottom: 12 }}>
      <summary><strong>Cadastrar tarifa oficial</strong></summary>
      <p className="small muted">Somente com fonte oficial (decreto, portaria, tabela publicada pelo operador). Para linha específica, informe o código; em branco vale para toda a rede.</p>
      <div className="grid-3">
        <Field label="Rede" id="fn"><select id="fn" value={f.network} onChange={set('network')}>{['ARTESP', 'SPTRANS', 'RAIL', 'MUNICIPAL', 'OTHER'].map((n) => <option key={n}>{n}</option>)}</select></Field>
        <Field label="Linha (opcional)" id="fr"><input id="fr" value={f.route} onChange={set('route')} /></Field>
        <Field label="Nome" id="fnm"><input id="fnm" value={f.name} onChange={set('name')} placeholder="Tarifa básica" /></Field>
        <Field label="Operador" id="fo"><input id="fo" value={f.operator} onChange={set('operator')} /></Field>
        <Field label="Valor (R$)" id="fa"><input id="fa" inputMode="decimal" value={f.amount} onChange={set('amount')} /></Field>
        <Field label="Pagamento" id="fp"><select id="fp" value={f.paymentCondition} onChange={set('paymentCondition')}>{Object.entries(PAY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="Vigente desde" id="fv"><input id="fv" type="date" value={f.validFrom} onChange={set('validFrom')} /></Field>
        <Field label="Vigente até (opcional)" id="fvt"><input id="fvt" type="date" value={f.validTo} onChange={set('validTo')} /></Field>
        <Field label="URL da fonte oficial" id="fs"><input id="fs" type="url" value={f.sourceUrl} onChange={set('sourceUrl')} /></Field>
      </div>
      <Field label="Evidência (documento, número, data de publicação)" id="fe"><textarea id="fe" rows={2} value={f.evidence} onChange={set('evidence')} /></Field>
      {act.view}
      <button className="btn primary" disabled={act.busy} onClick={() => act.run(() => adminApi.post('/fares/products', { ...f, amount: Number(f.amount.replace(',', '.')) }), 'Tarifa cadastrada e vigente.', `Cadastrar tarifa de ${f.amount} a partir de ${f.validFrom}?`).then((r) => r && onSaved())}>Cadastrar</button>
    </details>
  );
}

function NewRule({ onSaved }: { onSaved: () => void }) {
  const act = useAction();
  const [f, setF] = useState({ firstKind: 'ROUTE', firstRef: '', secondKind: 'RAIL_NETWORK', secondRef: '', totalAmount: '', paymentCondition: 'CARD', windowMinutes: '', ordered: false, priority: '10',
    validFrom: today(), validTo: '', sourceUrl: '', evidence: '', label: '' });
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const KINDS = { ROUTE: 'Linha', ROUTE_SET: 'Conjunto de linhas (vírgula)', RAIL_NETWORK: 'Rede de trilhos', RAIL_LINE: 'Linha de trilhos' };
  return (
    <details className="card" style={{ marginBottom: 12 }}>
      <summary><strong>Cadastrar regra de integração oficial</strong></summary>
      <p className="small muted">Se a janela de tempo não for publicada, deixe em branco: o MetriCK não presume janela.</p>
      <div className="grid-3">
        <Field label="Primeiro trecho" id="rk1"><select id="rk1" value={f.firstKind} onChange={set('firstKind')}>{Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="Referência" id="rr1"><input id="rr1" value={f.firstRef} onChange={set('firstRef')} /></Field>
        <Field label="Rótulo" id="rl"><input id="rl" value={f.label} onChange={set('label')} /></Field>
        <Field label="Segundo trecho" id="rk2"><select id="rk2" value={f.secondKind} onChange={set('secondKind')}>{Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="Referência" id="rr2"><input id="rr2" value={f.secondRef} onChange={set('secondRef')} /></Field>
        <Field label="Valor total integrado (R$)" id="rt"><input id="rt" inputMode="decimal" value={f.totalAmount} onChange={set('totalAmount')} /></Field>
        <Field label="Pagamento" id="rp"><select id="rp" value={f.paymentCondition} onChange={set('paymentCondition')}><option value="CARD">Cartão</option><option value="VALE_TRANSPORTE">Vale-transporte</option></select></Field>
        <Field label="Janela (min, se publicada)" id="rw"><input id="rw" inputMode="numeric" value={f.windowMinutes} onChange={set('windowMinutes')} /></Field>
        <Field label="Prioridade" id="rpr"><input id="rpr" inputMode="numeric" value={f.priority} onChange={set('priority')} /></Field>
        <Field label="Vigente desde" id="rv"><input id="rv" type="date" value={f.validFrom} onChange={set('validFrom')} /></Field>
        <Field label="Vigente até" id="rvt"><input id="rvt" type="date" value={f.validTo} onChange={set('validTo')} /></Field>
        <Field label="URL da fonte oficial" id="rs"><input id="rs" type="url" value={f.sourceUrl} onChange={set('sourceUrl')} /></Field>
      </div>
      <label className="chip"><input type="checkbox" checked={f.ordered} onChange={set('ordered')} /> Vale só nesta ordem</label>
      <Field label="Evidência" id="re"><textarea id="re" rows={2} value={f.evidence} onChange={set('evidence')} /></Field>
      {act.view}
      <button className="btn primary" disabled={act.busy} onClick={() => act.run(() => adminApi.post('/fares/rules', { ...f, totalAmount: Number(f.totalAmount.replace(',', '.')) }), 'Regra cadastrada.', 'Cadastrar esta regra de integração?').then((r) => r && onSaved())}>Cadastrar</button>
    </details>
  );
}
