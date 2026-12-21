import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import CompareForm from '../components/CompareForm';
import { Icon, StatusBadge } from '../components/ui';
import { api } from '../lib/api';
import { brl, date } from '../lib/format';
import { local } from '../lib/local';
import { encodeShare } from '../lib/query';
import type { Notice } from '../lib/types';

/** Início: pergunta direta (para onde vai?), atalhos e avisos. Sem excesso de informação. */
export default function Home() {
  const nav = useNavigate();
  const [favs, setFavs] = useState<any[]>([]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [status, setStatus] = useState<any>(null);
  useEffect(() => {
    local.all<any>('favorites').then((f) => setFavs(f.slice(0, 4))).catch(() => {});
    api.get<Notice[]>('/public-notices').then(setNotices).catch(() => {});
    api.get<any>('/status').then(setStatus).catch(() => {});
  }, []);
  return (
    <div className="page">
      <section className="hero">
        <div>
          <h1>MetriCK</h1>
          <p className="slogan">Inteligência em cada trajeto</p>
          <p className="small" style={{ color: '#cfd6de', maxWidth: 520 }}>Compare quanto custa de verdade cada forma de ir de um lugar a outro: coletivo com integrações, carro, moto, bicicleta, a pé, aplicativo e táxi. Com a origem de cada valor.</p>
        </div>
        <picture>
          <source srcSet="/brand/metrick-emblema-320.webp 1x, /brand/metrick-emblema-640.webp 2x" type="image/webp" />
          <img src="/brand/metrick-emblema.png" alt="" width={150} height={150} />
        </picture>
      </section>
      <div className="grid-2" style={{ marginTop: 16, alignItems: 'start' }}>
        <section className="card">
          <h2>Para onde você vai?</h2>
          <CompareForm compact onSubmit={(q) => nav(`/comparar?${encodeShare(q)}`)} />
        </section>
        <div className="grid">
          {notices.length > 0 && (
            <section className="card">
              <h2>Avisos</h2>
              {notices.slice(0, 3).map((n) => <div key={n.id} className={`alert ${n.severity === 'INFO' ? 'info' : 'warn'}`}><strong>{n.title}</strong><p className="small">{n.body}</p></div>)}
            </section>
          )}
          <section className="card">
            <h2>Seus trajetos</h2>
            {favs.length === 0 ? <p className="small muted">Salve uma comparação para acessá-la aqui. Fica apenas neste dispositivo.</p> : (
              <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                {favs.map((f) => (
                  <li key={f.id}><Link to={`/comparar?${encodeShare({ origin: f.origin, destination: f.destination, modes: f.modes })}`}>{f.name}</Link>
                    {f.lastTotal != null && <span className="small muted"> · último: {brl(f.lastTotal)} </span>}{f.lastStatus && <StatusBadge status={f.lastStatus} />}</li>
                ))}
              </ul>
            )}
            <Link to="/rotinas" className="small">Ver rotinas e custo mensal</Link>
          </section>
          <section className="card">
            <h2>Explorar</h2>
            <div className="grid-2">
              <Link className="btn" to="/mapa">{Icon.map} Mapa</Link>
              <Link className="btn" to="/transporte">{Icon.bus} Linhas e paradas</Link>
              <Link className="btn" to="/indicadores">{Icon.chart} Indicadores</Link>
              <Link className="btn" to="/sobre">Fontes e método</Link>
            </div>
          </section>
          {status && (
            <section className="card small muted">
              <strong>Cobertura atual:</strong> Taboão da Serra (SP), região piloto.
              {status.transit?.map((feed: {code: string; calendarEnd: string}) => <span key={feed.code}> Calendário {feed.code.replace('_GTFS', '')} até {date(feed.calendarEnd)}.</span>)}
              {status.fuelPrices?.version_label && <> Combustíveis: {status.fuelPrices.version_label}.</>}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
