import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import MapView, { fitTo, upsertGeoJSON, useMapInstance, styleReady } from '../components/MapView';
import ReportDialog from '../components/ReportDialog';
import { ErrorBox, Spinner, StatusBadge } from '../components/ui';
import { api } from '../lib/api';
import { brl, date } from '../lib/format';

const PAY: Record<string, string> = { ANY: 'Qualquer forma', CARD: 'Cartão', VALE_TRANSPORTE: 'Vale-transporte', CASH: 'Dinheiro', NO_INTEGRATION: 'Sem integração' };

/** Detalhe da linha: itinerário, pontos, partidas do dia, tarifa e integrações oficiais. */
export default function RouteDetail() {
  const { id } = useParams();
  const [day, setDay] = useState(() => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date()));
  const [r, setR] = useState<any>(null);
  const [error, setError] = useState<unknown>(null);
  const [pi, setPi] = useState(0);
  const [report, setReport] = useState(false);
  const { map, setMap, styleVersion, setStyleVersion } = useMapInstance();

  useEffect(() => { setR(null); api.get<any>(`/transit/routes/${encodeURIComponent(id!)}?date=${day}`).then(setR).catch(setError); }, [id, day]);
  const p = r?.patterns?.[pi];
  useEffect(() => {
    if (!map || !p || !styleReady(map)) return;
    upsertGeoJSON(map, 'route', { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: p.geometry } }] },
      [{ id: 'route-l', type: 'line', paint: { 'line-color': '#b3261e', 'line-width': 4 }, layout: { 'line-cap': 'round', 'line-join': 'round' } }]);
    upsertGeoJSON(map, 'route-stops', { type: 'FeatureCollection', features: p.stops.map((s: any) => ({ type: 'Feature', properties: { name: s.name }, geometry: { type: 'Point', coordinates: [s.lon, s.lat] } })) },
      [{ id: 'route-s', type: 'circle', paint: { 'circle-radius': 4, 'circle-color': '#fff', 'circle-stroke-color': '#b3261e', 'circle-stroke-width': 2 } }]);
    fitTo(map, p.geometry, 30);
  }, [map, styleVersion, p]);

  if (error) return <div className="page"><ErrorBox error={error} /><Link to="/transporte">Voltar</Link></div>;
  if (!r) return <div className="page"><Spinner /></div>;
  const official = r.fares.filter((f: any) => f.origin !== 'GTFS');
  return (
    <div className="page">
      <p className="small"><Link to="/transporte">Transporte</Link> › Linha {r.shortName}</p>
      <h1>{r.shortName} · {r.longName}</h1>
      <p className="small muted">{r.agency} · rede {r.network} · {r.dataVersion}</p>
      {r.notices.map((n: any) => <div key={n.id} className="alert warn"><strong>{n.title}</strong><p className="small">{n.body}</p></div>)}
      {!r.calendarCovered && <div className="alert warn">A programação disponível não cobre {date(r.date)}. Não há horários confiáveis para esta data.</div>}
      <div className="grid-2" style={{ alignItems: 'start' }}>
        <section className="card">
          <h2>Tarifa</h2>
          {official.length === 0 && <p>Tarifa oficial não importada. {r.gtfsFare != null && <>O GTFS informa {brl(r.gtfsFare)}, sem confirmação oficial.</>}</p>}
          {official.map((f: any, i: number) => (
            <div key={i}><span className="money" style={{ fontSize: '1.3rem' }}>{brl(f.amount)}</span> <StatusBadge status="OFFICIAL" />
              <span className="small muted"> {PAY[f.paymentCondition] ?? f.paymentCondition} · desde {date(f.validFrom)}</span>
              <div className="small muted">{f.source}</div></div>
          ))}
          {official.length > 0 && r.gtfsFare != null && <p className="small muted">GTFS informa {brl(r.gtfsFare)}{Math.abs(r.gtfsFare - official[0].amount) > 0.004 ? ', diferente da tarifa oficial; prevalece a oficial.' : ', igual à oficial.'}</p>}
          {r.integrations.length > 0 && (<>
            <h3>Integrações oficiais</h3>
            <div className="table-wrap"><table><thead><tr><th>Com</th><th>Pagamento</th><th>Total</th></tr></thead><tbody>
              {r.integrations.map((g: any, i: number) => <tr key={i}><td>{g.with}</td><td>{PAY[g.paymentCondition] ?? g.paymentCondition}</td><td className="money">{brl(g.totalAmount)}</td></tr>)}
            </tbody></table></div>
            <p className="small muted">{r.integrations[0].source}. Janela de tempo: {r.integrations[0].windowMinutes ? `${r.integrations[0].windowMinutes} min` : 'não publicada no quadro oficial'}.</p>
          </>)}
        </section>
        <section className="card" style={{ height: 320, padding: 0, overflow: 'hidden' }}>
          <MapView label={`Itinerário da linha ${r.shortName}`} onMap={setMap} onStyle={() => setStyleVersion((v) => v + 1)} />
        </section>
      </div>
      <section className="card" style={{ marginTop: 12 }}>
        <div className="row between" style={{ flexWrap: 'wrap' }}>
          <h2>Itinerário e horários</h2>
          <label className="row small">Data <input type="date" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} /></label>
        </div>
        <div className="tabs" role="tablist">
          {r.patterns.map((x: any, i: number) => <button key={x.id} role="tab" aria-selected={i === pi} onClick={() => setPi(i)}>Sentido {x.headsign}</button>)}
        </div>
        {p && (
          <div className="grid-2" style={{ alignItems: 'start' }}>
            <div>
              <p className="small">{p.tripsOnDate} partidas em {date(r.date)} · primeira {p.firstDeparture ?? '—'} · última {p.lastDeparture ?? '—'} · viagem programada de {p.scheduledMinutes} min</p>
              {p.departures.length ? <p className="small" style={{ lineHeight: 1.9 }}>{p.departures.map((d: string) => <span key={d} className="leg-pill" style={{ marginRight: 4 }}>{d}</span>)}</p>
                : <p className="small muted">Sem partidas programadas nesta data.</p>}
            </div>
            <ol className="small">{p.stops.map((s: any) => <li key={s.id + s.offsetMinutes}><Link to={`/transporte/parada/${encodeURIComponent(s.id)}`}>{s.name}</Link> <span className="muted">+{s.offsetMinutes} min</span></li>)}</ol>
          </div>
        )}
      </section>
      <section className="card small muted" style={{ marginTop: 12 }}>
        <strong>Limites:</strong> <ul>{r.limitations.map((l: string) => <li key={l}>{l}</li>)}</ul>
        Fonte: <a href={r.source.url} rel="noopener noreferrer" target="_blank">{r.source.code}</a>, coletado em {date(r.source.collectedAt)}.
        <div><button className="btn small ghost" onClick={() => setReport(true)}>Relatar erro nesta linha</button></div>
      </section>
      <ReportDialog open={report} onClose={() => setReport(false)} targetType="ROUTE" targetRef={`linha ${r.shortName}`} />
    </div>
  );
}
