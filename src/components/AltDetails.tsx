import { Link } from 'react-router-dom';
import type { Alternative } from '../lib/types';
import { brl, distance, duration, MODE_LABEL, STATUS_HELP, time, date } from '../lib/format';
import { StatusBadge } from './ui';
import { legLabel } from './AltCard';

/** Etapas, composição do custo, premissas, fontes e vigência (sob detalhe, sem poluir a tela principal). */
export default function AltDetails({ a, onSave, onShare, onReport }: { a: Alternative; onSave?: () => void; onShare?: () => void; onReport?: () => void }) {
  const c = a.cost;
  return (
    <div className="card" style={{ marginTop: 12 }}>
      <div className="row between"><h3>{a.title}</h3><StatusBadge status={c.status} /></div>
      <p className="small muted">{STATUS_HELP[c.status]}</p>
      <h4>Etapas</h4>
      <ol className="timeline">
        {a.orderedLegs.map((l, i) => (
          <li key={i} className={l.mode}>
            <div className="row between"><strong>{legLabel(l)}</strong><span className="small">{time(l.departure)} → {time(l.arrival)}</span></div>
            <div className="small">{l.fromName} → {l.toName}</div>
            {l.route?.longName && <div className="small muted">{l.route.longName}{l.route.headsign ? ` · sentido ${l.route.headsign}` : ''}</div>}
            <div className="small muted">{distance(l.distanceMeters)} · {duration(l.durationSeconds)}{l.waitSeconds ? ` · espera ${duration(l.waitSeconds)}` : ''}
              {l.estimatedCost != null ? ` · ${brl(l.estimatedCost)}` : l.mode === 'WALK' ? '' : ' · custo na composição'}</div>
            {l.notes?.map((n, j) => <div key={j} className="small muted">• {n}</div>)}
            {l.route?.id && <Link className="small" to={`/transporte/linha/${encodeURIComponent(l.route.id)}`}>Ver linha, horários e tarifas</Link>}
          </li>
        ))}
      </ol>
      <h4>Composição do custo</h4>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Componente</th><th>Valor</th><th>Natureza</th></tr></thead>
          <tbody>
            {c.items.map((it, i) => (
              <tr key={i}>
                <td>{it.label}<div className="small muted">{it.source}{it.validAt ? ` · vigência/coleta ${date(it.validAt)}` : ''}</div></td>
                <td className="money">{it.amount == null ? '—' : brl(it.amount)}{it.amountLow != null && <div className="small muted">{brl(it.amountLow)} a {brl(it.amountHigh)}</div>}</td>
                <td><StatusBadge status={it.status} /></td>
              </tr>
            ))}
            {c.unknownItems.map((u, i) => <tr key={'u' + i}><td>{u}</td><td>não determinado</td><td><StatusBadge status="UNAVAILABLE" /></td></tr>)}
            <tr><td><strong>{c.total != null ? 'Total' : 'Subtotal conhecido (não é o total)'}</strong></td><td className="money">{brl(c.total ?? c.subtotalKnown)}</td><td>{c.perUnit === 'VEHICLE' ? 'por veículo' : 'por pessoa'}</td></tr>
          </tbody>
        </table>
      </div>
      {c.economicCost != null && <p className="small">Custo econômico (cenário separado, não somado ao desembolso): <strong>{brl(c.economicCost)}</strong></p>}
      {Object.keys(c.feesIncluded).length > 0 && <p className="small muted">Despesas consideradas: {Object.entries(c.feesIncluded).map(([k, v]) => `${k === 'toll' ? 'pedágio' : k === 'parking' ? 'estacionamento' : k} ${v ? 'incluído' : 'não incluído'}`).join(' · ')}</p>}
      {(c.assumptions.length > 0 || a.warnings.length > 0 || c.warnings.length > 0) && (
        <details open={c.status === 'INCOMPLETE' || c.status === 'UNAVAILABLE'}>
          <summary>Premissas e avisos</summary>
          <ul className="small">{[...c.warnings, ...a.warnings].map((w, i) => <li key={'w' + i}>{w}</li>)}{c.assumptions.map((w, i) => <li key={'a' + i}>{w}</li>)}</ul>
        </details>
      )}
      {a.extras?.officialIntegrations?.length > 0 && (
        <details><summary>Integrações oficiais das linhas usadas</summary>
          <ul className="small">{a.extras.officialIntegrations.map((x: any, i: number) => <li key={i}>Linha {x.route} com {x.with}: {brl(x.totalAmount)} ({x.paymentCondition === 'VALE_TRANSPORTE' ? 'vale-transporte' : 'cartão'}){x.windowMinutes ? `, até ${x.windowMinutes} min` : ''}</li>)}</ul>
        </details>
      )}
      <details><summary>Método e dados</summary>
        <ul className="small">
          <li>Método: {c.methodVersion ?? '—'}</li>
          <li>Roteamento: {a.routingProvider}</li>
          <li>Dados de rota: {a.routeDataVersion}</li>
          <li>Cobertura: {a.coverage.description}</li>
          {a.extras?.emissionsNote && <li>{a.extras.emissionsNote}</li>}
          <li>Modos: {a.modes.map((m) => MODE_LABEL[m] ?? m).join(', ')}</li>
        </ul>
      </details>
      <div className="row" style={{ marginTop: 10 }}>
        {onSave && <button className="btn small" onClick={onSave}>Salvar neste dispositivo</button>}
        {onShare && <button className="btn small" onClick={onShare}>Compartilhar link</button>}
        {onReport && <button className="btn small ghost" onClick={onReport}>Relatar problema</button>}
      </div>
    </div>
  );
}
