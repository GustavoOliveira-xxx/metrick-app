import { useState } from 'react';
import { Field } from '../components/ui';
import { MODE_LABEL } from '../lib/format';
import { ALL_MODES } from '../lib/query';
import { adminApi, fmtTs, Loading, useAction, useAdmin } from './common';

/** Cidades e regiões: status, modalidades habilitadas, pesos de ordenação, extensão de roteamento e notas de cobertura. */
export function Regions() {
  const { data, error, loading, reload } = useAdmin<any[]>('/regions');
  const act = useAction();
  const [nw, setNw] = useState({ code: '', name: '', municipalityCode: '', coverageNotes: '' });
  return (
    <div>
      <h1>Cidades e regiões</h1>
      <p className="small muted">A cobertura é configurada por região; nada de cidade fica fixo no código. Ativar exige limite municipal (IBGE) ou extensão de roteamento.</p>
      {act.view}
      <Loading error={error} loading={loading && !data}>
        {data?.map((r) => <RegionEditor key={r.id} r={r} onSaved={reload} />)}
      </Loading>
      <section className="card" style={{ marginTop: 12 }}>
        <h2>Nova região (rascunho)</h2>
        <div className="grid-2">
          <Field label="Código" id="nc" hint="ex.: embu-das-artes"><input id="nc" value={nw.code} onChange={(e) => setNw({ ...nw, code: e.target.value })} /></Field>
          <Field label="Nome" id="nn"><input id="nn" value={nw.name} onChange={(e) => setNw({ ...nw, name: e.target.value })} /></Field>
          <Field label="Código IBGE do município" id="nm" hint="7 dígitos; o limite é copiado da malha importada."><input id="nm" value={nw.municipalityCode} onChange={(e) => setNw({ ...nw, municipalityCode: e.target.value })} /></Field>
          <Field label="Notas de cobertura" id="nn2"><input id="nn2" value={nw.coverageNotes} onChange={(e) => setNw({ ...nw, coverageNotes: e.target.value })} /></Field>
        </div>
        <button className="btn" disabled={act.busy} onClick={() => act.run(() => adminApi.post('/regions', { ...nw, municipalityCode: nw.municipalityCode || undefined }), 'Região criada como rascunho.').then((r) => r && reload())}>Criar</button>
      </section>
    </div>
  );
}

function RegionEditor({ r, onSaved }: { r: any; onSaved: () => void }) {
  const act = useAction();
  const cfg = r.config ?? {};
  const [f, setF] = useState({ name: r.name, status: r.status, coverageNotes: r.coverage_notes ?? '', enabledModes: (cfg.enabledModes ?? ALL_MODES) as string[],
    weights: { cost: 0.45, time: 0.4, walking: 0.1, transfers: 0.05, ...(cfg.rankingWeights ?? {}) } as Record<string, number>, extent: r.routing_extent ? r.routing_extent.join(', ') : '' });
  const sum = Object.values(f.weights).reduce((a, b) => a + Number(b), 0);
  function save() {
    const ext = f.extent.trim() ? f.extent.split(',').map((x: string) => Number(x.trim())) : null;
    return act.run(() => adminApi.post(`/regions/${r.id}`, { name: f.name, status: f.status, coverageNotes: f.coverageNotes, enabledModes: f.enabledModes, rankingWeights: f.weights, routingExtent: ext }),
      'Região salva.', f.status !== r.status ? `Alterar situação de ${r.status} para ${f.status}?` : undefined).then((x) => x && onSaved());
  }
  return (
    <section className="card" style={{ marginBottom: 12 }}>
      <div className="row between"><h2>{r.name} <span className="small muted">({r.code}{r.is_pilot ? ', piloto' : ''})</span></h2><span className="small muted">atualizada {fmtTs(r.updated_at)}</span></div>
      <div className="grid-2">
        <Field label="Nome" id={'n' + r.id}><input id={'n' + r.id} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Situação" id={'s' + r.id}><select id={'s' + r.id} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="DRAFT">Rascunho</option><option value="ACTIVE">Ativa</option><option value="INACTIVE">Inativa</option></select></Field>
        <Field label="Extensão de roteamento [lonMín, latMín, lonMáx, latMáx]" id={'e' + r.id} hint={r.has_boundary ? 'Limite municipal presente.' : 'Sem limite municipal.'}><input id={'e' + r.id} value={f.extent} onChange={(e) => setF({ ...f, extent: e.target.value })} /></Field>
        <Field label="Notas de cobertura (públicas)" id={'c' + r.id}><textarea id={'c' + r.id} rows={2} value={f.coverageNotes} onChange={(e) => setF({ ...f, coverageNotes: e.target.value })} /></Field>
      </div>
      <fieldset><legend>Modalidades habilitadas</legend>
        <div className="chips">{ALL_MODES.map((m) => <label key={m} className={`chip ${f.enabledModes.includes(m) ? 'on' : ''}`}><input type="checkbox" checked={f.enabledModes.includes(m)}
          onChange={() => setF({ ...f, enabledModes: f.enabledModes.includes(m) ? f.enabledModes.filter((x) => x !== m) : [...f.enabledModes, m] })} />{MODE_LABEL[m]}</label>)}</div>
      </fieldset>
      <fieldset><legend>Pesos da ordenação “Equilíbrio” (soma {sum.toFixed(2)})</legend>
        <div className="grid-3">{(['cost', 'time', 'walking', 'transfers'] as const).map((k) => (
          <Field key={k} label={{ cost: 'Custo', time: 'Tempo', walking: 'Caminhada', transfers: 'Baldeações' }[k]} id={k + r.id}>
            <input id={k + r.id} type="number" min={0} max={1} step={0.05} value={f.weights[k]} onChange={(e) => setF({ ...f, weights: { ...f.weights, [k]: Number(e.target.value) } })} /></Field>
        ))}</div>
      </fieldset>
      {act.view}
      <button className="btn primary" disabled={act.busy} onClick={save}>Salvar</button>
    </section>
  );
}
