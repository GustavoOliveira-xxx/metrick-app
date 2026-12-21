import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import MapView, { maplibregl, upsertGeoJSON, useMapInstance, styleReady } from '../components/MapView';
import ReportDialog from '../components/ReportDialog';
import { ErrorBox, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { date } from '../lib/format';
import type { Region } from '../lib/types';

interface Layer { code: string; name: string; description: string; category: string; geometryType: string; featureCount: number; version: string; updatedAt: string;
  source: { name: string; attribution: string; license: string; url: string } }
const COLORS: Record<string, string> = { escolas: '#1d4f8a', saude: '#b3261e', bicicletas: '#1c6b3a', ciclovias: '#1c8a4a', estacoes: '#5a3d8a', trilhos: '#5a3d8a', terminais: '#c49343' };
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Mapa territorial: limite da região, pontos do coletivo e camadas temáticas com fonte e data. */
export default function MapPage() {
  const nav = useNavigate();
  const { map, setMap, styleVersion, setStyleVersion } = useMapInstance();
  const [layers, setLayers] = useState<Layer[] | null>(null);
  const [regions, setRegions] = useState<Region[]>([]);
  const [on, setOn] = useState<Record<string, boolean>>({ stops: true, boundary: true });
  const [error, setError] = useState<unknown>(null);
  const [point, setPoint] = useState<{ lat: number; lon: number; label: string } | null>(null);
  const [report, setReport] = useState(false);
  const [view, setView] = useState<'map' | 'list'>('map');
  const cache = useRef<Record<string, any>>({});
  const popup = useRef<maplibregl.Popup | null>(null);

  useEffect(() => {
    api.get<Layer[]>('/layers').then(setLayers).catch(setError);
    api.get<Region[]>('/regions').then(setRegions).catch(() => {});
  }, []);

  // Limite da região piloto.
  useEffect(() => {
    if (!map || !styleReady(map)) return;
    const feats = regions.filter((r) => r.boundary).map((r) => ({ type: 'Feature', properties: { name: r.name }, geometry: r.boundary }));
    upsertGeoJSON(map, 'boundary', { type: 'FeatureCollection', features: on.boundary ? feats : [] }, [
      { id: 'boundary-line', type: 'line', paint: { 'line-color': '#f04a2e', 'line-width': 2, 'line-dasharray': [3, 2] } },
    ]);
  }, [map, styleVersion, regions, on.boundary]);

  // Pontos do coletivo na área visível.
  useEffect(() => {
    if (!map) return;
    let t: any;
    const load = async () => {
      if (!styleReady(map)) return;
      if (!on.stops || map.getZoom() < 13) { upsertGeoJSON(map, 'stops', { type: 'FeatureCollection', features: [] }, stopLayers); return; }
      const b = map.getBounds();
      try {
        const r = await api.get<any>(`/transit/stops?bbox=${b.getWest()},${b.getSouth()},${b.getEast()},${b.getNorth()}&limit=500`);
        upsertGeoJSON(map, 'stops', { type: 'FeatureCollection', features: r.items.map((s: any) => ({ type: 'Feature', properties: { kind: 'stop', id: s.id, name: s.name, routes: s.routes.join(', ') },
          geometry: { type: 'Point', coordinates: [s.lon, s.lat] } })) }, stopLayers);
      } catch { /* mantém pontos anteriores */ }
    };
    const deb = () => { clearTimeout(t); t = setTimeout(load, 250); };
    load(); map.on('moveend', deb);
    return () => { map.off('moveend', deb); clearTimeout(t); };
  }, [map, styleVersion, on.stops]);

  // Camadas temáticas sob demanda.
  useEffect(() => {
    if (!map || !layers) return;
    (async () => {
      for (const l of layers) {
        const id = 'lyr-' + l.code;
        if (!on[l.code]) { if (map.getSource(id)) upsertGeoJSON(map, id, { type: 'FeatureCollection', features: [] }, []); continue; }
        if (!cache.current[l.code]) { try { cache.current[l.code] = await api.get(`/layers/${l.code}/data`); } catch (e) { setError(e); continue; } }
        if (!styleReady(map)) return;
        const color = COLORS[l.code] ?? '#6b7785';
        const lyr = l.geometryType.includes('Line')
          ? [{ id: id + '-l', type: 'line', paint: { 'line-color': color, 'line-width': l.code === 'trilhos' ? 3 : 2.5 } }]
          : [{ id: id + '-p', type: 'circle', paint: { 'circle-radius': 5, 'circle-color': color, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1 } }];
        upsertGeoJSON(map, id, { ...cache.current[l.code], features: cache.current[l.code].features.map((f: any) => ({ ...f, properties: { ...f.properties, kind: 'layer', layer: l.name } })) }, lyr, 'stops-c');
      }
    })();
  }, [map, styleVersion, layers, on]);

  function onClick(ll: { lng: number; lat: number }) {
    if (!map) return;
    const f = map.queryRenderedFeatures(map.project(ll), { layers: map.getStyle().layers.filter((l) => l.id === 'stops-c' || l.id.startsWith('lyr-')).map((l) => l.id) })[0];
    popup.current?.remove();
    setPoint({ lat: ll.lat, lon: ll.lng, label: f?.properties?.name ?? f?.properties?.nome ?? `${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)}` });
    if (!f) return;
    const p = f.properties as any;
    const html = p.kind === 'stop'
      ? `<strong>${esc(p.name)}</strong><br><span>Linhas: ${esc(p.routes)}</span><br><a href="/transporte/parada/${encodeURIComponent(p.id)}">Próximas partidas</a>`
      : `<strong>${esc(p.nome ?? p.tipo ?? p.layer)}</strong><br><span>${esc(p.layer)}${p.tipo ? ' · ' + esc(p.tipo) : ''}</span>`;
    popup.current = new maplibregl.Popup({ closeButton: true, maxWidth: '260px' }).setLngLat(ll).setHTML(html).addTo(map);
  }
  const go = (k: 'o' | 'd') => point && nav(`/comparar?${k}=${point.lat.toFixed(5)},${point.lon.toFixed(5)},${encodeURIComponent(point.label)}`);

  return (
    <div className={`split ${view === 'list' ? 'list-only' : 'map-first'}`}>
      <div className="panel">
        <h1>Mapa</h1>
        <div className="row tabs map-toggle" role="tablist" aria-label="Exibição">
          <button role="tab" aria-selected={view === 'map'} onClick={() => setView('map')}>Mapa</button>
          <button role="tab" aria-selected={view === 'list'} onClick={() => setView('list')}>Camadas</button>
        </div>
        {point && (
          <div className="card">
            <strong>{point.label}</strong>
            <div className="row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
              <button className="btn small" onClick={() => go('o')}>Sair daqui</button>
              <button className="btn small" onClick={() => go('d')}>Ir para cá</button>
              <button className="btn small ghost" onClick={() => setReport(true)}>Relatar problema aqui</button>
            </div>
          </div>
        )}
        <fieldset className="card">
          <legend>Camadas</legend>
          <label className="legend-item"><input type="checkbox" checked={!!on.boundary} onChange={(e) => setOn({ ...on, boundary: e.target.checked })} /><span className="sw" style={{ borderColor: '#f04a2e', borderStyle: 'dashed', borderWidth: 2 }} /> Limite da região piloto (IBGE)</label>
          <label className="legend-item"><input type="checkbox" checked={!!on.stops} onChange={(e) => setOn({ ...on, stops: e.target.checked })} /><span className="sw" style={{ background: '#16191d', borderRadius: 99 }} /> Pontos de ônibus metropolitanos (ARTESP, aproxime o mapa)</label>
          {!layers && !error && <Spinner />}
          {layers?.map((l) => (
            <label key={l.code} className="legend-item" title={l.description}>
              <input type="checkbox" checked={!!on[l.code]} onChange={(e) => setOn({ ...on, [l.code]: e.target.checked })} />
              <span className="sw" style={{ background: COLORS[l.code] ?? '#6b7785', borderRadius: l.geometryType.includes('Line') ? 1 : 99, height: l.geometryType.includes('Line') ? 4 : 14 }} />
              {l.name} <span className="small muted">({l.featureCount.toLocaleString('pt-BR')})</span>
            </label>
          ))}
          <ErrorBox error={error} />
        </fieldset>
        <details className="card small">
          <summary>Fontes e atualização</summary>
          <ul>
            <li>Limites: IBGE, Malha Municipal e Setores Censitários 2022.</li>
            <li>Pontos de ônibus: GTFS ARTESP (linhas metropolitanas). Linhas municipais e SPTrans ainda não importadas.</li>
            {layers?.map((l) => <li key={l.code}>{l.name}: {l.source.attribution}, {l.source.license}; versão {l.version}, atualizado em {date(l.updatedAt)}.</li>)}
          </ul>
          <p>O mapeamento colaborativo pode estar incompleto. A ausência de um item no mapa não significa que ele não existe.</p>
        </details>
        <p className="small"><Link to="/indicadores">Ver indicadores territoriais</Link></p>
      </div>
      <div className="mapcol">
        <MapView label="Mapa territorial com camadas" onMap={setMap} onStyle={() => setStyleVersion((v) => v + 1)} onClick={onClick} zoom={13} />
      </div>
      <ReportDialog open={report} onClose={() => setReport(false)} targetType="MAP" targetRef={point ? `${point.lat.toFixed(4)},${point.lon.toFixed(4)}` : undefined} />
    </div>
  );
}
const stopLayers = [
  { id: 'stops-c', type: 'circle', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 3, 17, 7], 'circle-color': '#16191d', 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } },
];
