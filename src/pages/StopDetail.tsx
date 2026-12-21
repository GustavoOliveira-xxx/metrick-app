import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import ReportDialog from '../components/ReportDialog';
import { Empty, ErrorBox, Spinner } from '../components/ui';
import { api } from '../lib/api';

/** Próximas partidas programadas em um ponto (horário do GTFS, sem tempo real). */
export default function StopDetail() {
  const { id } = useParams();
  const [s, setS] = useState<any>(null);
  const [error, setError] = useState<unknown>(null);
  const [report, setReport] = useState(false);
  useEffect(() => { api.get<any>(`/transit/stops/${encodeURIComponent(id!)}`).then(setS).catch(setError); }, [id]);
  if (error) return <div className="page"><ErrorBox error={error} /></div>;
  if (!s) return <div className="page"><Spinner /></div>;
  return (
    <div className="page">
      <p className="small"><Link to="/transporte">Transporte</Link> › Ponto</p>
      <h1>{s.name}</h1>
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <Link className="btn small" to={`/comparar?o=${s.lat},${s.lon},${encodeURIComponent(s.name)}`}>Sair deste ponto</Link>
        <Link className="btn small" to={`/comparar?d=${s.lat},${s.lon},${encodeURIComponent(s.name)}`}>Ir até este ponto</Link>
        <button className="btn small ghost" onClick={() => setReport(true)}>Relatar problema</button>
      </div>
      <section className="card" style={{ marginTop: 12 }}>
        <h2>Próximas partidas programadas</h2>
        {!s.calendarCovered && <div className="alert warn">A programação disponível não cobre a data de hoje.</div>}
        {s.departures.length === 0 ? <Empty>Nenhuma partida programada nas próximas 3 horas.</Empty> : (
          <div className="table-wrap"><table><thead><tr><th>Horário</th><th>Linha</th><th>Sentido</th></tr></thead><tbody>
            {s.departures.map((d: any, i: number) => <tr key={i}><td className="money">{d.time}</td><td><Link to={`/transporte/linha/${encodeURIComponent(d.route)}`}>{d.routeName}</Link></td><td>{d.headsign}</td></tr>)}
          </tbody></table></div>
        )}
        <p className="small muted">Horários programados ({s.dataVersion}); não há posição em tempo real. Feriados podem alterar a operação.</p>
      </section>
      <ReportDialog open={report} onClose={() => setReport(false)} targetType="STOP" targetRef={`ponto ${s.id} ${s.name}`} />
    </div>
  );
}
