import { hasDb, q } from '../core/db.js';
import { haversine } from '../core/geo.js';
import { autocomplete, orsConfigured, OrsUnavailable, reverse } from '../routing/ors.js';
import { runtime } from '../routing/runtime.js';
import { activeRegions } from './regions.js';

/**
 * Busca de lugares: catálogo local (pontos de ônibus do GTFS e lugares das camadas OSM: estações, terminais, escolas, saúde)
 * e, quando configurado, o geocodificador do openrouteservice (Pelias) restrito à área atendida.
 */
const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
interface Entry { label: string; detail: string; lat: number; lon: number; kind: string; key: string }
let local: { at: number; entries: Entry[] } | null = null;

async function catalog() {
  if (local && Date.now() - local.at < 600_000) return local.entries;
  const entries: Entry[] = [];
  const n = runtime().net;
  if (n) {
    const S = n.f.stops, seen = new Set<string>();
    for (let i = 0; i < n.stopCount; i++) {
      const k = norm(S.name[i]) + Math.round(S.lat[i] * 500) + Math.round(S.lon[i] * 500);
      if (seen.has(k)) continue;
      seen.add(k);
      entries.push({ label: S.name[i], detail: 'Ponto de ônibus', lat: S.lat[i], lon: S.lon[i], kind: 'STOP', key: norm(S.name[i]) });
    }
  }
  if (hasDb()) {
    const rows = await q(`SELECT l.code, l.name, f->'properties'->>'nome' AS nome, f->'geometry' AS g FROM map_layer l, jsonb_array_elements(l.data->'features') f
        WHERE l.active AND l.code IN ('estacoes','terminais','escolas','saude','bicicletas') AND f->'properties'->>'nome' IS NOT NULL`).catch(() => []);
    for (const r of rows) {
      const g = r.g;
      const c = g?.type === 'Point' ? g.coordinates : g?.type === 'Polygon' ? g.coordinates[0][0] : g?.type === 'MultiPolygon' ? g.coordinates[0][0][0] : null;
      if (!c) continue;
      entries.push({ label: r.nome, detail: r.name, lat: c[1], lon: c[0], kind: 'PLACE', key: norm(r.nome) });
    }
  }
  local = { at: Date.now(), entries };
  return entries;
}

export async function searchPlaces(text: string, focusLat?: number, focusLon?: number) {
  const t = norm(text);
  if (t.length < 3) return { items: [], providers: [] };
  const words = t.split(' ');
  const scored = (await catalog()).filter((e) => words.every((w) => e.key.includes(w)))
    .map((e) => ({ e, s: (e.key.startsWith(t) ? 0 : 1) + (e.kind === 'PLACE' ? 0 : 0.5) + (focusLat != null && focusLon != null ? haversine(focusLat, focusLon, e.lat, e.lon) / 20000 : 0) }))
    .sort((a, b) => a.s - b.s).slice(0, 8).map(({ e }) => ({ label: e.label, detail: e.detail, lat: e.lat, lon: e.lon, source: e.kind === 'STOP' ? 'GTFS de transporte coletivo' : 'OpenStreetMap' }));
  const providers = ['Catálogo local (GTFS e OpenStreetMap)'];
  let remote: any[] = [];
  let note: string | null = null;
  if (orsConfigured()) {
    const regions = await activeRegions();
    const ext = regions.find((r) => r.extent)?.extent;
    try {
      remote = (await autocomplete(text, ext ?? undefined, focusLat != null && focusLon != null ? [focusLon, focusLat] : undefined))
        .map((p) => ({ label: p.name, detail: p.label, lat: p.lat, lon: p.lon, source: 'openrouteservice (OpenStreetMap/OpenAddresses)' }));
      providers.push('openrouteservice');
    } catch (e) {
      note = e instanceof OrsUnavailable ? e.message : 'Busca de endereços indisponível no momento.';
    }
  } else note = 'Busca de endereços completa indisponível (serviço de geocodificação não configurado); use o mapa ou pontos de referência.';
  return { items: [...remote.slice(0, 6), ...scored].slice(0, 12), providers, note };
}

export async function reversePlace(lat: number, lon: number) {
  if (orsConfigured()) {
    try {
      const r = (await reverse(lat, lon))[0];
      if (r) return { label: r.label, lat, lon, source: 'openrouteservice' };
    } catch { /* recorre ao catálogo local */ }
  }
  const near = (await catalog()).map((e) => ({ e, d: haversine(lat, lon, e.lat, e.lon) })).sort((a, b) => a.d - b.d)[0];
  if (near && near.d < 150) return { label: `Perto de ${near.e.label}`, lat, lon, source: 'Catálogo local' };
  return { label: `${lat.toFixed(5)}, ${lon.toFixed(5)}`, lat, lon, source: 'Coordenadas' };
}
