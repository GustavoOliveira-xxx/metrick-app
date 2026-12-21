import type { Alternative } from '../lib/types';
import { brl, distance, duration, MODE_COLOR, MODE_LABEL, time } from '../lib/format';
import { StatusBadge } from './ui';

export function legLabel(l: Alternative['orderedLegs'][number]) {
  if (l.route) return `${MODE_LABEL[l.mode] ?? l.mode} ${l.route.shortName ?? ''}`.trim();
  return MODE_LABEL[l.mode] ?? l.mode;
}

/** Cartão de alternativa: destaca o custo total (nunca a tarifa de um trecho) e a natureza do preço. */
export default function AltCard({ a, selected, onSelect, rank }: { a: Alternative; selected: boolean; onSelect: () => void; rank?: string }) {
  const c = a.cost;
  const known = c.total != null;
  return (
    <button className={`alt ${selected ? 'selected' : ''}`} onClick={onSelect} aria-pressed={selected} aria-label={`${a.title}: ${known ? brl(c.total) : 'custo não determinado'}, ${duration(a.durationSeconds)}`}>
      <div className="row between">
        <strong>{a.title}</strong>
        <StatusBadge status={c.status} />
      </div>
      <div className="row between" style={{ marginTop: 4 }}>
        <div>
          {known ? (
            <span className="money price">{brl(c.total)}</span>
          ) : c.subtotalKnown != null ? (
            <span><span className="money price">≥ {brl(c.subtotalKnown)}</span> <span className="small muted">subtotal conhecido (falta {c.unknownItems.length} item)</span></span>
          ) : (
            <span className="money price muted">Sem preço</span>
          )}
          {c.intervalLow != null && c.intervalHigh != null && <div className="small muted">faixa {brl(c.intervalLow)} a {brl(c.intervalHigh)}</div>}
          <div className="small muted">{c.perUnit === 'VEHICLE' ? 'por veículo' : 'por pessoa'}{a.extras?.perPersonIfShared != null ? ` · ${brl(a.extras.perPersonIfShared)} por pessoa se dividido` : ''}</div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div className="money" style={{ fontSize: '1.15rem' }}>{duration(a.durationSeconds)}</div>
          <div className="small muted">{time(a.departure)} → {time(a.arrival)}</div>
        </div>
      </div>
      <div className="legs" aria-hidden="true">
        {a.orderedLegs.map((l, i) => (
          <span key={i} className="leg-pill" style={{ borderLeft: `4px solid ${l.route?.color ? '#' + l.route.color : MODE_COLOR[l.mode] ?? '#888'}` }}>{legLabel(l)}</span>
        ))}
      </div>
      <div className="meta">
        <span>{distance(a.distanceMeters)}</span>
        {a.walkingDistanceMeters > 0 && <span>caminhada {distance(a.walkingDistanceMeters)}</span>}
        {a.transfers > 0 && <span>{a.transfers} {a.transfers === 1 ? 'conexão' : 'conexões'}</span>}
        {a.waitSeconds ? <span>espera {duration(a.waitSeconds)}</span> : null}
        {a.emissionsKgCo2 != null && <span>{a.emissionsKgCo2.toLocaleString('pt-BR')} kg CO₂</span>}
        {rank && <span>{rank}</span>}
      </div>
    </button>
  );
}
