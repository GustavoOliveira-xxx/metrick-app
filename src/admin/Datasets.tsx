import { useState } from 'react';
import { Field } from '../components/ui';
import { adminApi, fmtTs, Json, Loading, useAction, useAdmin } from './common';

const KIND: Record<string, string> = { TERRITORY: 'Território (IBGE)', LAYER: 'Camada do mapa', FARE_TABLE: 'Tabela de tarifas', FUEL_PRICES: 'Preços de combustíveis', GTFS: 'Rede GTFS' };
const MAX = 4 * 1024 * 1024;

/** CSV simples (separador vírgula ou ponto e vírgula, cabeçalho na primeira linha) para objetos. */
function parseCsv(text: string) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  const sep = (lines[0].match(/;/g)?.length ?? 0) > (lines[0].match(/,/g)?.length ?? 0) ? ';' : ',';
  const split = (l: string) => { const out: string[] = []; let cur = '', q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === sep && !q) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out.map((x) => x.trim()); };
  const head = split(lines[0]);
  return lines.slice(1).map((l) => Object.fromEntries(split(l).map((v, i) => [head[i], /^-?\d+([.,]\d+)?$/.test(v) && !/^0\d/.test(v) ? Number(v.replace(',', '.')) : v])));
}

/** Dados e indicadores: importar (JSON, GeoJSON, CSV), ver inconsistências, rejeitar, ativar e recalcular indicadores. */
export function Datasets() {
  const ds = useAdmin<any[]>('/datasets');
  const sources = useAdmin<any[]>('/sources');
  const runs = useAdmin<any[]>('/indicators/runs');
  const regions = useAdmin<any[]>('/regions');
  const act = useAction();
  const [f, setF] = useState({ kind: 'LAYER', sourceCode: 'OSM', subject: '', label: '', sourceUrl: '', collectedAt: '', regionId: '' });
  const [file, setFile] = useState<{ name: string; data: any; size: number } | null>(null);
  const [fileErr, setFileErr] = useState<string | null>(null);
  const [gtfsUrl, setGtfsUrl] = useState('');

  async function pick(e: React.ChangeEvent<HTMLInputElement>) {
    setFileErr(null); setFile(null);
    const fl = e.target.files?.[0];
    if (!fl) return;
    if (/\.zip$/i.test(fl.name)) { setFileErr('Arquivos GTFS (ZIP) são processados pela rotina de atualização de dados: use o campo “Atualizar rede GTFS” abaixo com a URL oficial do arquivo.'); return; }
    if (fl.size > MAX) { setFileErr('Arquivo acima de 4 MB (limite das funções gratuitas). Divida por município ou simplifique a geometria.'); return; }
    const text = await fl.text();
    try {
      let data: any = /\.csv$/i.test(fl.name) ? parseCsv(text) : JSON.parse(text);
      if (Array.isArray(data) && f.kind === 'FARE_TABLE') data = { validFrom: data[0]?.validFrom, fares: data };
      if (Array.isArray(data) && f.kind === 'FUEL_PRICES') data = { prices: data };
      setFile({ name: fl.name, data, size: fl.size });
    } catch { setFileErr('Não foi possível ler o arquivo. Use JSON, GeoJSON ou CSV com cabeçalho.'); }
  }
  async function doImport() {
    if (!file) return;
    const r: any = await act.run(() => adminApi.post('/datasets/import', { ...f, regionId: f.regionId ? Number(f.regionId) : null, data: file.data, sourceUrl: f.sourceUrl || null, collectedAt: f.collectedAt || null }),
      (x: any) => x.status === 'REJECTED' ? 'Importação recusada pela validação; veja os erros na lista.' : x.duplicate ? 'Este arquivo já foi importado antes (mesmo conteúdo).' : 'Importado e validado. Revise e ative.');
    if (r) { setFile(null); ds.reload(); }
  }
  return (
    <div>
      <h1>Dados e indicadores</h1>
      {act.view}
      <section className="card">
        <h2>Importar conjunto de dados</h2>
        <div className="grid-3">
          <Field label="Tipo" id="dk"><select id="dk" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{['TERRITORY', 'LAYER', 'FARE_TABLE', 'FUEL_PRICES'].map((k) => <option key={k} value={k}>{KIND[k]}</option>)}</select></Field>
          <Field label="Fonte" id="dsrc"><select id="dsrc" value={f.sourceCode} onChange={(e) => setF({ ...f, sourceCode: e.target.value })}>{sources.data?.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}</select></Field>
          <Field label={f.kind === 'TERRITORY' ? 'Recorte (MUNICIPALITY ou CENSUS_SECTOR)' : f.kind === 'LAYER' ? 'Código da camada' : 'Assunto (opcional)'} id="dsub"><input id="dsub" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} /></Field>
          <Field label="Rótulo da versão" id="dl"><input id="dl" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} /></Field>
          <Field label="URL de origem" id="du"><input id="du" type="url" value={f.sourceUrl} onChange={(e) => setF({ ...f, sourceUrl: e.target.value })} /></Field>
          <Field label="Data da coleta" id="dc"><input id="dc" type="date" value={f.collectedAt} onChange={(e) => setF({ ...f, collectedAt: e.target.value })} /></Field>
          <Field label="Região" id="dr"><select id="dr" value={f.regionId} onChange={(e) => setF({ ...f, regionId: e.target.value })}><option value="">Geral</option>{regions.data?.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></Field>
          <Field label="Arquivo (JSON, GeoJSON ou CSV, até 4 MB)" id="df"><input id="df" type="file" accept=".json,.geojson,.csv,.zip" onChange={pick} /></Field>
        </div>
        <details className="small"><summary>Formatos aceitos</summary>
          <ul>
            <li>Território: GeoJSON com propriedades code (CD_SETOR/CD_MUN), name e population.</li>
            <li>Camada: GeoJSON de pontos ou linhas (até 20.000 feições).</li>
            <li>Tarifas: JSON da coleta EMTU ou {'{validFrom, fares:[{network, route, name, amount, paymentCondition, sourceUrl, evidence}], transferRules:[…]}'}; CSV com as colunas de fares.</li>
            <li>Combustíveis: JSON da coleta ANP ou CSV com municipalityCode, municipality, product, mean, periodStart, periodEnd.</li>
          </ul>
        </details>
        {fileErr && <div className="alert warn">{fileErr}</div>}
        {file && <p className="small">{file.name}: {(file.size / 1024).toFixed(0)} KB · {Array.isArray(file.data?.features) ? `${file.data.features.length} feições` : Array.isArray(file.data?.fares) ? `${file.data.fares.length} tarifas` : 'pronto'}</p>}
        <button className="btn primary" disabled={!file || act.busy} onClick={doImport}>Importar e validar</button>
        <p className="small muted">Importar não publica: a versão fica validada até ser ativada. Conteúdo idêntico (mesmo checksum) não é duplicado.</p>
      </section>
      <section className="card" style={{ marginTop: 12 }}>
        <h2>Atualizar rede GTFS e coletas automáticas</h2>
        <p className="small">GTFS (ZIP de dezenas de MB), tarifas EMTU e preços ANP são processados pela rotina “Atualizar dados” do repositório (GitHub Actions, gratuita), que gera os arquivos da rede e publica nova versão na Vercel.</p>
        <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <input aria-label="URL oficial do GTFS (opcional)" placeholder="URL oficial do GTFS (opcional; padrão ARTESP)" value={gtfsUrl} onChange={(e) => setGtfsUrl(e.target.value)} style={{ flex: 1, minWidth: 260 }} />
          <button className="btn" disabled={act.busy} onClick={() => act.run(() => adminApi.post('/data/refresh', { gtfsUrl: gtfsUrl || undefined }), 'Atualização solicitada. Acompanhe no GitHub Actions; a nova versão aparece após a publicação.', 'Disparar a rotina de atualização de dados?')}>Atualizar dados das fontes</button>
        </div>
      </section>
      <section className="card" style={{ marginTop: 12 }}>
        <h2>Versões importadas</h2>
        <Loading error={ds.error} loading={ds.loading && !ds.data}>
          <div className="table-wrap"><table><thead><tr><th>#</th><th>Tipo</th><th>Versão</th><th>Fonte</th><th>Situação</th><th>Coleta / importação</th><th>Validação</th><th></th></tr></thead><tbody>
            {ds.data?.map((d) => (
              <tr key={d.id}><td>{d.id}</td><td>{KIND[d.kind] ?? d.kind}{d.subject ? ` · ${d.subject}` : ''}</td><td className="small">{d.version_label}{d.region_code ? ` (${d.region_code})` : ''}</td><td className="small">{d.source_name}</td>
                <td>{d.status}{d.activated_at ? <div className="small muted">ativada {fmtTs(d.activated_at)}</div> : null}</td>
                <td className="small">{fmtTs(d.collected_at)}<br />{fmtTs(d.imported_at)}</td>
                <td className="small">{d.errors?.length ? <details open><summary>{d.errors.length} erro(s)</summary><ul>{d.errors.slice(0, 20).map((x: string, i: number) => <li key={i}>{x}</li>)}</ul></details> : null}
                  {d.warnings?.length ? <details><summary>{d.warnings.length} aviso(s)</summary><ul>{d.warnings.slice(0, 50).map((x: string, i: number) => <li key={i}>{x}</li>)}</ul></details> : null}
                  {d.stats && <details><summary>Estatísticas</summary><Json v={d.stats} /></details>}</td>
                <td className="row" style={{ flexDirection: 'column', gap: 4 }}>
                  {['PENDING', 'VALIDATED'].includes(d.status) && d.kind !== 'GTFS' && <button className="btn small primary" disabled={act.busy} onClick={() => act.run(() => adminApi.post(`/datasets/${d.id}/activate`), (r: any) => 'Ativada.' + (r.hint ? ' ' + r.hint : ''), 'Ativar esta versão? A versão ativa anterior do mesmo tipo será substituída (mantida no histórico).').then((r) => r && ds.reload())}>Ativar</button>}
                  {['PENDING', 'VALIDATED'].includes(d.status) && <button className="btn small ghost" disabled={act.busy} onClick={() => act.run(() => adminApi.post(`/datasets/${d.id}/reject`), 'Rejeitada.', 'Rejeitar esta versão?').then((r) => r && ds.reload())}>Rejeitar</button>}
                </td></tr>
            ))}
          </tbody></table></div>
        </Loading>
      </section>
      <section className="card" style={{ marginTop: 12 }}>
        <div className="row between"><h2>Cálculos de indicadores</h2>
          <button className="btn" disabled={act.busy} onClick={() => act.run(() => adminApi.post('/indicators/run', {}), (r: any) => `Calculado: ${r.values} valores (cálculo ${r.runId}), já ativo.`, 'Recalcular os indicadores com os dados ativos agora?').then((r) => r && runs.reload())}>Recalcular agora</button></div>
        <Loading error={runs.error} loading={runs.loading && !runs.data}>
          <table><thead><tr><th>#</th><th>Início</th><th>Situação</th><th>Entradas</th><th></th></tr></thead><tbody>
            {runs.data?.map((r) => <tr key={r.id}><td>{r.id}{r.active ? ' (ativo)' : ''}</td><td>{fmtTs(r.started_at)}</td><td>{r.status}{r.message ? `: ${r.message}` : ''}</td><td><details className="small"><summary>ver</summary><Json v={r.inputs} /></details></td>
              <td>{!r.active && r.status === 'SUCCEEDED' && <button className="btn small ghost" onClick={() => act.run(() => adminApi.post(`/indicators/runs/${r.id}/activate`), 'Cálculo ativado.', 'Voltar a exibir este cálculo publicamente?').then((x) => x && runs.reload())}>Ativar</button>}</td></tr>)}
          </tbody></table>
        </Loading>
      </section>
    </div>
  );
}
