import { Json, adminApi, fmtD, fmtTs, Loading, useAction, useAdmin } from './common';

const CAT: Record<string, string> = { CAR_STANDARD: 'Carro, categoria básica', CAR_COMFORT: 'Carro, categoria superior', MOTO: 'Moto' };

/** Estudo independente de preços de aplicativo: ajuste robusto (Huber), validação cruzada, publicação com faixa P10 a P90. */
export function PriceStudy() {
  const models = useAdmin<any[]>('/models');
  const act = useAction();
  return (
    <div>
      <h1>Estudo de preços</h1>
      <p className="small muted">O modelo usa só observações aprovadas dos últimos 180 dias (mínimo de 30 por categoria). A estimativa publicada aparece ao visitante como “Estimado”, com faixa e método; nunca como preço da empresa.</p>
      {act.view}
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        {Object.entries(CAT).map(([k, v]) => <button key={k} className="btn" disabled={act.busy} onClick={() => act.run(() => adminApi.post('/models/fit', { category: k }), (m: any) => `Modelo ${v} v${m.version} ajustado como rascunho. Revise as métricas antes de publicar.`).then((r) => r && models.reload())}>Ajustar: {v}</button>)}
      </div>
      <Loading error={models.error} loading={models.loading && !models.data}>
        {models.data?.length === 0 && <p className="small muted" style={{ marginTop: 12 }}>Nenhum modelo ajustado ainda.</p>}
        {models.data?.map((m) => (
          <section key={m.id} className="card" style={{ marginTop: 12 }}>
            <div className="row between"><h2>{CAT[m.category] ?? m.category} · v{m.version}</h2><span className="small muted">{m.status} · criado {fmtTs(m.created_at)}{m.published_at ? ` · publicado ${fmtTs(m.published_at)}` : ''}</span></div>
            <p className="small">{m.sample_count} amostras de {fmtD(m.period_from)} a {fmtD(m.period_to)} · método {m.method}</p>
            <div className="grid-2"><div><strong className="small">Parâmetros</strong><Json v={m.params} /></div><div><strong className="small">Validação</strong><Json v={m.metrics} /></div></div>
            <div className="row" style={{ marginTop: 8 }}>
              {m.status === 'DRAFT' && <button className="btn small primary" disabled={act.busy} onClick={() => act.run(() => adminApi.post(`/models/${m.id}/publish`), 'Publicado.', 'Publicar este modelo? Ele substitui o publicado da mesma categoria.').then((r) => r && models.reload())}>Publicar</button>}
              {m.status === 'DRAFT' && <button className="btn small ghost" disabled={act.busy} onClick={() => act.run(() => adminApi.post(`/models/${m.id}/status`, { status: 'REJECTED' }), 'Rejeitado.').then((r) => r && models.reload())}>Rejeitar</button>}
              {m.status === 'PUBLISHED' && <button className="btn small ghost" disabled={act.busy} onClick={() => act.run(() => adminApi.post(`/models/${m.id}/status`, { status: 'RETIRED' }), 'Aposentado.', 'Aposentar? A estimativa deixará de aparecer ao público.').then((r) => r && models.reload())}>Aposentar</button>}
            </div>
          </section>
        ))}
      </Loading>
    </div>
  );
}
