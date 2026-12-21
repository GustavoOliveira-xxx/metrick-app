import * as maplibregl from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
type MLMap = maplibregl.Map;
// O worker é servido como arquivo próprio do site (CSP 'self'), sem depender da resolução automática de URL.
maplibregl.setWorkerUrl(workerUrl);
import { useEffect, useRef, useState } from 'react';
import { useTheme } from '../lib/theme';

/** Mapa base OpenFreeMap (dados OpenStreetMap), sem chave. Camadas temáticas são adicionadas pelas telas. */
const STYLES = { light: 'https://tiles.openfreemap.org/styles/positron', dark: 'https://tiles.openfreemap.org/styles/dark' };
export const DEFAULT_CENTER: [number, number] = [-46.7916, -23.6262];

export function useMapInstance() {
  const [map, setMap] = useState<MLMap | null>(null);
  const [styleVersion, setStyleVersion] = useState(0);
  return { map, setMap, styleVersion, setStyleVersion };
}

interface Props {
  onMap: (m: MLMap | null) => void; onStyle: () => void; center?: [number, number]; zoom?: number; label: string; className?: string;
  onClick?: (lngLat: { lng: number; lat: number }) => void;
}

export default function MapView({ onMap, onStyle, center = DEFAULT_CENTER, zoom = 12, label, className, onClick }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MLMap | null>(null);
  const theme = useTheme();
  const [failed, setFailed] = useState(false);
  const clickRef = useRef(onClick);
  clickRef.current = onClick;

  useEffect(() => {
    if (!ref.current) return;
    let m: MLMap;
    try {
      m = new maplibregl.Map({ container: ref.current, style: STYLES[theme], center, zoom, attributionControl: { compact: true }, cooperativeGestures: false });
    } catch {
      setFailed(true);
      return;
    }
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    m.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
    m.on('style.load', () => onStyle());
    m.on('click', (e) => clickRef.current?.(e.lngLat));
    m.on('error', (e) => { if (String(e?.error?.message ?? '').includes('Failed to fetch')) console.warn('Falha ao carregar parte do mapa base'); });
    mapRef.current = m;
    onMap(m);
    return () => { onMap(null); m.remove(); mapRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const m = mapRef.current;
    if (m) m.setStyle(STYLES[theme]);
  }, [theme]);

  if (failed) return <div className={`map ${className ?? ''}`} role="img" aria-label={label}><div className="empty">O mapa não pôde ser exibido neste navegador (WebGL indisponível). As informações continuam disponíveis em lista.</div></div>;
  return <div ref={ref} className={`map ${className ?? ''}`} role="region" aria-label={label} />;
}

/** Estilo pronto para receber fontes/camadas (isStyleLoaded também espera blocos do mapa base). */
export const styleReady = (m: MLMap) => !!(m as any).style?._loaded;

/** Cria ou atualiza uma fonte GeoJSON e suas camadas de forma idempotente. */
export function upsertGeoJSON(m: MLMap, id: string, data: any, layers: maplibregl.LayerSpecification[] | any[], before?: string) {
  if (!styleReady(m)) return;
  const src = m.getSource(id) as maplibregl.GeoJSONSource | undefined;
  if (src) src.setData(data);
  else m.addSource(id, { type: 'geojson', data });
  for (const l of layers) if (!m.getLayer(l.id)) m.addLayer({ ...l, source: id }, before && m.getLayer(before) ? before : undefined);
}
export function removeGeoJSON(m: MLMap, id: string, layerIds: string[]) {
  for (const l of layerIds) if (m.getLayer(l)) m.removeLayer(l);
  if (m.getSource(id)) m.removeSource(id);
}
export function fitTo(m: MLMap, coords: number[][], padding = 50) {
  if (!coords.length) return;
  const b = new maplibregl.LngLatBounds(coords[0] as [number, number], coords[0] as [number, number]);
  for (const c of coords) b.extend(c as [number, number]);
  m.fitBounds(b, { padding, maxZoom: 16, duration: 400 });
}
export { maplibregl };
