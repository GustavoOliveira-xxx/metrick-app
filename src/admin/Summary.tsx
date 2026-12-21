import { Link } from 'react-router-dom';
import { adminApi, fmtD, fmtTs, Loading, useAction, useAdmin } from './common';

/** Resumo operacional: pendências, situação dos dados, cotas e uso agregado (sem dados pessoais). */
export function Summary() {
  const { data: s, error, loading, reload } = useAdmin<any>('/summary');
  const act = useAction();
  const usage = (s?.usage ?? []) as { day: string; metric: string; count: number }[];
  const byMetric = usage.reduce<Record<string, number>>((m, u) => ({ ...m, [u.metric]: (m[u.metric] ?? 0) + Number(u.count) }), {});
  return (
    <div>
      <h1>Resumo</h1>
      <Loading error={error} loading={loading && !s}>
        {s && (
          <div className="grid">
            <div className="grid-3">
              <div className="card"><div className="small muted">Contribuições pendentes</div><div className="kpi">{s.pending?.contributions ?? 0}</div><Link to="/admin/comunidade" className="small">Moderar</Link></div>
              <div className="card"><div className="small muted">Observações de preço pendentes</div><div className="kpi">{s.pending?.observations ?? 0}</div><Link to="/admin/comunidade" className="small">Revisar</Link></div>
              <div className="card"><div className="small muted">Avisos ativos</div><div className="kpi">{s.activeNotices}</div><Link to="/admin/comunidade" className="small">Gerenciar</Link></div>
            </div>
            <section className="card">
              <h2>Situação dos dados</h2>
              <ul className="small">
                <li>Banco de dados: {s.data.database ? 'conectado' : 'indisponível'} · grafo de caminhada: {s.data.routing.walkGraph ? `carregado (${s.data.routing.walkChecksum})` : 'ausente'}{s.data.routing.loadError ? ` · erro: ${s.data.routing.loadError}` : ''}</li>
                {s.data.transit.map((t: any) => (
                  <li key={t.code}><strong>{t.code}</strong>: coletado {fmtTs(t.collectedAt)}, calendário {fmtD(t.calendarStart)} a {fmtD(t.calendarEnd)}.
                    {!t.coversToday && <strong className="badge UNAVAILABLE"> Não cobre hoje</strong>}
                    {t.daysUntilCalendarEnd != null && t.daysUntilCalendarEnd <= 30 && <strong> Vigência termina em {t.daysUntilCalendarEnd} dia(s): atualize o GTFS.</strong>}
                    {t.warnings?.length > 0 && <ul>{t.warnings.map((w: string) => <li key={w}>{w}</li>)}</ul>}</li>
                ))}
                <li>Combustíveis: {s.data.fuelPrices?.version_label ?? 'sem dados'}.</li>
                <li>Tarifas oficiais ativas: {s.data.fares?.products ?? 0}.</li>
              </ul>
              {s.githubDataWorkflow
                ? <button className="btn small" disabled={act.busy} onClick={() => act.run(() => adminApi.post('/data/refresh'), 'Atualização solicitada. O GitHub Actions coleta GTFS, tarifas e combustíveis e publica uma nova versão (alguns minutos).', 'Disparar a atualização automática de dados agora?')}>Atualizar dados das fontes</button>
                : <p className="small muted">Atualização automática pelo painel não configurada (variáveis GITHUB_DATA_WORKFLOW_TOKEN e GITHUB_REPOSITORY_SLUG). A coleta semanal agendada no repositório continua funcionando.</p>}
              {act.view}
            </section>
            <section className="card">
              <h2>Rotas viárias (openrouteservice, plano gratuito)</h2>
              {s.ors.configured ? (
                <table><thead><tr><th>Serviço</th><th>Usado hoje (esta instância)</th><th>Limite diário</th><th>Por minuto</th></tr></thead><tbody>
                  {Object.entries(s.ors).filter(([k]) => k !== 'configured').map(([k, v]: any) => <tr key={k}><td>{k}</td><td>{v.usedToday}</td><td>{v.perDay}</td><td>{v.perMinute}</td></tr>)}
                </tbody></table>
              ) : <div className="alert warn">Chave ORS_API_KEY não configurada: carro, moto, bicicleta e geocodificação externa ficam indisponíveis (a pé e coletivo funcionam).</div>}
              <p className="small muted">O total do dia aparece em “Uso”, abaixo (métricas ors_*).</p>
            </section>
            <section className="card">
              <h2>Uso nos últimos 30 dias</h2>
              {Object.keys(byMetric).length === 0 ? <p className="small muted">Sem registros.</p> : (
                <table><thead><tr><th>Métrica</th><th>Total</th></tr></thead><tbody>{Object.entries(byMetric).sort().map(([k, v]) => <tr key={k}><td>{k}</td><td>{v.toLocaleString('pt-BR')}</td></tr>)}</tbody></table>
              )}
              <p className="small muted">Contadores agregados; nenhuma origem, destino ou IP é armazenado.</p>
            </section>
            <section className="card">
              <h2>Estudo de preços</h2>
              <p className="small">Mínimo de {s.observations.minSamples} amostras aprovadas por categoria para ajustar um modelo.</p>
              <ul className="small">{s.observations.byStatus.map((b: any, i: number) => <li key={i}>{b.category}: {b.n} {b.status}</li>)}</ul>
              <p className="small">Modelos publicados: {s.publishedModels.length ? s.publishedModels.map((m: any) => `${m.category} v${m.version}`).join(', ') : 'nenhum'}.</p>
            </section>
            <button className="btn small ghost" onClick={reload}>Atualizar resumo</button>
          </div>
        )}
      </Loading>
    </div>
  );
}
