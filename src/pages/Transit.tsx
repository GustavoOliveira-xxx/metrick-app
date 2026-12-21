import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Empty, ErrorBox, Field, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { brl, date } from '../lib/format';

interface RouteItem { id: string; shortName: string; longName: string; network: string; agency: string; gtfsFare: number | null; stopCount: number; servesPilot: boolean }
interface List { total: number; items: RouteItem[]; dataVersion: string; calendarEnd: string }

/** Consulta de linhas e pontos do transporte coletivo com dados importados. */
export default function Transit() {
  const [sp, setSp] = useSearchParams();
  const [q, setQ] = useState(sp.get('q') ?? '');
  const scope = sp.get('scope') ?? 'pilot';
  const [data, setData] = useState<List | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [stops, setStops] = useState<any[] | null>(null);
  const [stopQ, setStopQ] = useState('');

  useEffect(() => {
    const ac = new AbortController();
    const t = setTimeout(() => {
      setError(null);
      api.get<List>(`/transit/routes?scope=${scope}&limit=200${q ? `&q=${encodeURIComponent(q)}` : ''}`, ac.signal).then(setData).catch((e) => e?.name !== 'AbortError' && setError(e));
    }, 200);
    return () => { clearTimeout(t); ac.abort(); };
  }, [q, scope]);

  function nearMe() {
    navigator.geolocation?.getCurrentPosition(
      (p) => api.get<any>(`/transit/stops?near=${p.coords.latitude},${p.coords.longitude}&radius=600&limit=30`).then((r) => setStops(r.items)).catch(setError),
      () => setError(new Error('Não foi possível obter sua localização. Busque o ponto pelo nome.')), { timeout: 10000 });
  }
  async function searchStops(e: React.FormEvent) {
    e.preventDefault();
    if (stopQ.trim().length < 3) return;
    try { setStops((await api.get<any>(`/transit/stops?q=${encodeURIComponent(stopQ)}&limit=40`)).items); } catch (err) { setError(err); }
  }

  return (
    <div className="page">
      <h1>Transporte coletivo</h1>
      <div className="alert info small">
        Dados importados: linhas metropolitanas da ARTESP/EMTU (GTFS e tarifas oficiais). Ônibus municipais de Taboão da Serra, SPTrans, Metrô e CPTM ainda não têm horários importados;
        a integração com trilhos aparece pelas tarifas oficiais de integração da EMTU. {data && <>Programação válida até {date(data.calendarEnd)}.</>}
      </div>
      <div className="grid-2" style={{ alignItems: 'start' }}>
        <section className="card">
          <h2>Linhas</h2>
          <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
            <input aria-label="Buscar linha por número ou destino" placeholder="Número ou destino (ex.: 090, Vila Sônia)" value={q}
              onChange={(e) => { setQ(e.target.value); setSp((p) => { p.set('q', e.target.value); return p; }, { replace: true }); }} style={{ flex: 1, minWidth: 200 }} />
            <select aria-label="Abrangência" value={scope} onChange={(e) => setSp((p) => { p.set('scope', e.target.value); return p; }, { replace: true })}>
              <option value="pilot">Que atendem Taboão da Serra</option><option value="all">Todas as importadas</option>
            </select>
          </div>
          <ErrorBox error={error} />
          {!data && !error && <Spinner />}
          {data && data.items.length === 0 && <Empty>Nenhuma linha encontrada com esse termo.</Empty>}
          {data && (
            <>
              <p className="small muted">{data.total} linha(s) · {data.dataVersion}</p>
              <ul style={{ listStyle: 'none', padding: 0 }}>
                {data.items.map((r) => (
                  <li key={r.id} style={{ borderBottom: '1px solid var(--border)', padding: '8px 0' }}>
                    <Link to={`/transporte/linha/${encodeURIComponent(r.id)}`}><strong>{r.shortName}</strong> {r.longName}</Link>
                    <div className="small muted">{r.agency} · {r.stopCount} pontos{r.gtfsFare != null ? ` · tarifa no GTFS ${brl(r.gtfsFare)} (confira a oficial no detalhe)` : ''}</div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
        <section className="card">
          <h2>Pontos de parada</h2>
          <form onSubmit={searchStops} className="row" style={{ gap: 8 }}>
            <Field label="Nome ou endereço do ponto" id="sq"><input id="sq" value={stopQ} onChange={(e) => setStopQ(e.target.value)} /></Field>
            <button className="btn">Buscar</button>
          </form>
          <button className="btn small ghost" onClick={nearMe}>Pontos perto de mim</button>
          <p className="small muted">Sua localização é usada só neste pedido e não fica guardada.</p>
          {stops && stops.length === 0 && <Empty>Nenhum ponto encontrado.</Empty>}
          {stops && stops.length > 0 && (
            <ul style={{ listStyle: 'none', padding: 0 }}>
              {stops.map((s) => (
                <li key={s.id} style={{ borderBottom: '1px solid var(--border)', padding: '8px 0' }}>
                  <Link to={`/transporte/parada/${encodeURIComponent(s.id)}`}>{s.name}</Link>
                  <div className="small muted">Linhas: {s.routes.join(', ')}{s.distanceMeters != null ? ` · ${Math.round(s.distanceMeters)} m` : ''}</div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
