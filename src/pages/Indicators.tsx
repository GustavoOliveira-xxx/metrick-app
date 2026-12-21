import { useEffect, useMemo, useState } from 'react';
import MapView, { fitTo, upsertGeoJSON, useMapInstance, styleReady } from '../components/MapView';
import ReportDialog from '../components/ReportDialog';
import { ErrorBox, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { dateTime, num } from '../lib/format';

interface Value { scopeKind: string; scopeCode: string; scopeName: string; value: number | null; status: string; note: string | null }
interface Ind { code: string; name: string; unit: string; category: string; definition: string; methodology: string; limitations: string; higher_is_better: boolean | null; version: number; sectorMap: boolean; values: Value[] }
const RAMP = ['#fdeee9', '#f9c3b4', '#f2917a', '#e05a3f', '#b3261e'];
const rampFor = (n: number) => (n === 0 ? [RAMP[2]] : Array.from({ length: n + 1 }, (_, i) => RAMP[Math.round((i * 4) / n)]));
const VSTATUS: Record<string, string> = { OK: 'Completo', PARTIAL: 'Parcial', NO_DATA: 'Sem dado', NOT_APPLICABLE: 'Não se aplica' };

/** Indicadores territoriais reprodutíveis, com método, limites, versão e mapa por setor censitário quando aplicável. */
export default function Indicators() {
  const [d, setD] = useState<{ run: any; indicators: Ind[] } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [sectors, setSectors] = useState<any>(null);
  const [report, setReport] = useState(false);
  const { map, setMap, styleVersion, setStyleVersion } = useMapInstance();
  useEffect(() => { api.get<any>('/indicators').then((r) => { setD(r); setSel((r.indicators.find((i: Ind) => i.code === 'population_density' && i.sectorMap) ?? r.indicators.find((i: Ind) => i.sectorMap))?.code ?? null); }).catch(setError); }, []);
  useEffect(() => { if (sel) { setSectors(null); api.get(`/indicators/${sel}/sectors`).then(setSectors).catch(setError); } }, [sel]);
  const breaks = useMemo(() => {
    const v = (sectors?.features ?? []).map((f: any) => f.properties.value).filter((x: any) => x != null).sort((a: number, b: number) => a - b);
    const b = v.length ? [0.2, 0.4, 0.6, 0.8].map((q) => v[Math.floor(q * (v.length - 1))]) : [];
    return b.filter((x: number, i: number) => i === 0 ? x > v[0] : x > b[i - 1]); // limites estritamente crescentes
  }, [sectors]);
  useEffect(() => {
    if (!map || !sectors || !styleReady(map)) return;
    const ramp = rampFor(breaks.length);
    const color: any = ['case', ['==', ['typeof', ['get', 'value']], 'number'], breaks.length ? ['step', ['get', 'value'], ramp[0], ...breaks.flatMap((b, i) => [b, ramp[i + 1]])] : ramp[0], '#c9cfd6'];
    upsertGeoJSON(map, 'sectors', sectors, [
      { id: 'sectors-f', type: 'fill', paint: { 'fill-color': color, 'fill-opacity': 0.72 } },
      { id: 'sectors-l', type: 'line', paint: { 'line-color': '#ffffff', 'line-width': 0.4 } },
    ]);
    map.setPaintProperty('sectors-f', 'fill-color', color);
    fitTo(map, sectors.features.flatMap((f: any) => f.geometry.type === 'Polygon' ? f.geometry.coordinates[0] : f.geometry.coordinates.flatMap((p: any) => p[0])), 20);
  }, [map, styleVersion, sectors, breaks]);
  useEffect(() => {
    if (!map) return;
    const h = (e: any) => { const f = map.queryRenderedFeatures(e.point, { layers: map.getLayer('sectors-f') ? ['sectors-f'] : [] })[0]; if (f) setHover(f.properties); };
    map.on('mousemove', h); map.on('click', h);
    return () => { map.off('mousemove', h); map.off('click', h); };
  }, [map]);
  const [hover, setHover] = useState<any>(null);
  const cur = d?.indicators.find((i) => i.code === sel);

  if (error && !d) return <div className="page"><ErrorBox error={error} /></div>;
  if (!d) return <div className="page"><Spinner /></div>;
  const cats = [...new Set(d.indicators.map((i) => i.category))];
  return (
    <div className="page">
      <h1>Indicadores territoriais</h1>
      <p className="small muted">Cálculo versão {d.run?.id} em {dateTime(d.run?.computedAt)}, a partir de IBGE (Censo 2022), GTFS ARTESP/SPTrans e OpenStreetMap. Valores parciais indicam que nem todas as redes de transporte estão importadas.</p>
      {cats.map((c) => (
        <section key={c} className="card" style={{ marginBottom: 12 }}>
          <h2 style={{ textTransform: 'capitalize' }}>{c.toLowerCase()}</h2>
          <div className="grid-3">
            {d.indicators.filter((i) => i.category === c).map((i) => {
              const v = i.values.find((x) => x.scopeKind === 'MUNICIPALITY') ?? i.values[0];
              return (
                <div key={i.code} className="card" style={{ boxShadow: 'none' }}>
                  <div className="small muted">{i.name}</div>
                  <div className="kpi">{v?.value == null ? <span className="muted">Sem dado</span> : <>{num(v.value, i.unit === 'habitantes' || i.unit === 'linhas' || i.unit === 'pontos' ? 0 : 1)} <span className="small">{i.unit}</span></>}</div>
                  {i.unit === '%' && v?.value != null && <div className="bar" aria-hidden="true"><span style={{ width: `${Math.min(100, v.value)}%` }} /></div>}
                  <div className="small muted">{v?.scopeName} · {VSTATUS[v?.status] ?? v?.status}</div>
                  {v?.note && <div className="small muted">{v.note}</div>}
                  <details className="small"><summary>Método e limites</summary><p><strong>Definição:</strong> {i.definition}</p><p><strong>Método:</strong> {i.methodology}</p><p><strong>Limites:</strong> {i.limitations}</p><p>Versão do indicador {i.version}.</p></details>
                  {i.sectorMap && <button className="btn small ghost" onClick={() => { setSel(i.code); document.getElementById('mapa-setores')?.scrollIntoView({ behavior: 'smooth' }); }}>Ver por setor</button>}
                </div>
              );
            })}
          </div>
        </section>
      ))}
      <section className="card" id="mapa-setores">
        <div className="row between" style={{ flexWrap: 'wrap' }}>
          <h2>Mapa por setor censitário</h2>
          <select aria-label="Indicador no mapa" value={sel ?? ''} onChange={(e) => setSel(e.target.value)}>
            {d.indicators.filter((i) => i.sectorMap).map((i) => <option key={i.code} value={i.code}>{i.name}</option>)}
          </select>
        </div>
        <div style={{ height: 420, position: 'relative', borderRadius: 10, overflow: 'hidden' }}>
          <MapView label={`Mapa de ${cur?.name ?? 'indicador'} por setor`} onMap={setMap} onStyle={() => setStyleVersion((v) => v + 1)} zoom={12} />
          {!sectors && <div className="map-overlay" style={{ top: 10, left: 10 }}><Spinner /></div>}
          {hover && <div className="map-overlay" style={{ top: 10, left: 10 }}>Setor {hover.code}<br /><strong>{hover.value == null || hover.value === 'null' ? 'Sem dado' : `${num(Number(hover.value), 1)} ${cur?.unit ?? ''}`}</strong>{hover.population != null && <><br />População {num(Number(hover.population), 0)}</>}</div>}
        </div>
        {sectors && breaks.length > 0 && (
          <div className="row small" style={{ flexWrap: 'wrap', marginTop: 8 }} aria-label="Legenda">
            {rampFor(breaks.length).map((c, i, arr) => <span key={c} className="legend-item"><span className="sw" style={{ background: c }} />{i === 0 ? `< ${num(breaks[0], 1)}` : i === arr.length - 1 ? `≥ ${num(breaks[i - 1], 1)}` : `${num(breaks[i - 1], 1)} a ${num(breaks[i], 1)}`}</span>)}
            <span className="legend-item"><span className="sw" style={{ background: '#c9cfd6' }} />Sem dado (diferente de zero)</span>
          </div>
        )}
        {sectors && breaks.length === 0 && <p className="small">Todos os setores com dado têm o mesmo valor.</p>}
        <p className="small muted">Classes por quintis. Cinza indica ausência de dado, não valor zero.</p>
        <button className="btn small ghost" onClick={() => setReport(true)}>Relatar problema em indicador</button>
      </section>
      <ReportDialog open={report} onClose={() => setReport(false)} targetType="INDICATOR" targetRef={cur?.code} />
    </div>
  );
}
