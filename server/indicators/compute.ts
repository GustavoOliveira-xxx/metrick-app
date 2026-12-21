import { haversine, pointInGeometry } from '../core/geo.js';
import type { TransitNetwork } from '../routing/network.js';
import type { WalkGraph } from '../routing/walkGraph.js';

/**
 * Indicadores territoriais reprodutíveis (definições em mobility_indicator). Sem PostGIS: áreas por amostragem em grade
 * regular (~50 m) dentro dos polígonos, proporção aplicada à área oficial do IBGE; extensões por subdivisão geodésica.
 */
export interface Unit { kind: 'MUNICIPALITY' | 'CENSUS_SECTOR'; code: string; geom: any; population: number | null; areaKm2: number }
export interface Value { indicator: string; kind: string; code: string; value: number | null; status: 'OK' | 'NO_DATA' | 'PARTIAL'; note: string | null }
export interface Inputs { municipality: Unit; sectors: Unit[]; net: TransitNetwork | null; walk: WalkGraph | null; cycleLines: number[][][]; schools: number[][]; health: number[][] }

const GRID_M = 50;

function bbox(g: any) {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  const visit = (x: any) => { if (typeof x[0] === 'number') { a = Math.min(a, x[0]); b = Math.min(b, x[1]); c = Math.max(c, x[0]); d = Math.max(d, x[1]); } else x.forEach(visit); };
  visit(g.coordinates);
  return [a, b, c, d];
}

/** Índice espacial simples de pontos (células de ~0,005°). */
class PointIndex {
  cells = new Map<string, number[][]>();
  constructor(pts: number[][]) { for (const p of pts) { const k = this.key(p[0], p[1]); (this.cells.get(k) ?? this.cells.set(k, []).get(k)!).push(p); } }
  key(lon: number, lat: number) { return Math.floor(lon / 0.005) + ':' + Math.floor(lat / 0.005); }
  within(lon: number, lat: number, m: number) {
    const r = Math.ceil(m / 450) + 1, cx = Math.floor(lon / 0.005), cy = Math.floor(lat / 0.005);
    for (let x = cx - r; x <= cx + r; x++) for (let y = cy - r; y <= cy + r; y++)
      for (const p of this.cells.get(x + ':' + y) ?? []) if (haversine(lat, lon, p[1], p[0]) <= m) return true;
    return false;
  }
}

function gridPoints(g: any) {
  const [a, b, c, d] = bbox(g);
  const lat0 = (b + d) / 2;
  const dLat = GRID_M / 111_320, dLon = GRID_M / (111_320 * Math.cos((lat0 * Math.PI) / 180));
  const out: number[][] = [];
  for (let y = b + dLat / 2; y < d; y += dLat) for (let x = a + dLon / 2; x < c; x += dLon) if (pointInGeometry(x, y, g)) out.push([x, y]);
  return out;
}

function clippedLength(lines: number[][][], g: any) {
  const [a, b, c, d] = bbox(g);
  let m = 0;
  for (const l of lines) for (let i = 1; i < l.length; i++) {
    const [x1, y1] = l[i - 1], [x2, y2] = l[i];
    if (Math.max(x1, x2) < a || Math.min(x1, x2) > c || Math.max(y1, y2) < b || Math.min(y1, y2) > d) continue;
    const seg = haversine(y1, x1, y2, x2), n = Math.max(1, Math.ceil(seg / 10));
    for (let k = 0; k < n; k++) { const t = (k + 0.5) / n; if (pointInGeometry(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, g)) m += seg / n; }
  }
  return m / 1000;
}

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

export function computeIndicators(inp: Inputs): Value[] {
  const out: Value[] = [];
  const put = (indicator: string, u: Unit, value: number | null, status: Value['status'] = 'OK', note: string | null = null) =>
    out.push({ indicator, kind: u.kind, code: u.code, value: value == null ? null : r4(value), status: value == null && status === 'OK' ? 'NO_DATA' : status, note });
  const net = inp.net;
  const stops: number[][] = [];
  const stopRoutes: Set<string>[] = [];
  if (net) {
    const S = net.f.stops;
    for (let i = 0; i < net.stopCount; i++) {
      stops.push([S.lon[i], S.lat[i], i]);
      const rs = new Set<string>();
      for (let k = 0; k < net.stopPatterns[i].length; k += 2) rs.add(net.f.routes[net.f.patterns[net.stopPatterns[i][k]].route].id);
      stopRoutes.push(rs);
    }
  }
  const idx = new PointIndex(stops);
  // grade da área municipal, atribuída aos setores
  const mun = inp.municipality;
  const grid = gridPoints(mun.geom);
  const near = grid.map((p) => idx.within(p[0], p[1], 500));
  const sectorBoxes = inp.sectors.map((s) => bbox(s.geom));
  const sectorOf = grid.map(([x, y]) => inp.sectors.findIndex((s, i) => { const b = sectorBoxes[i]; return x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3] && pointInGeometry(x, y, s.geom); }));
  // acessibilidade a pé pela rede: Dijkstra multiorigem a partir de todos os pontos
  let walkDist: Float32Array | null = null;
  if (net && inp.walk) {
    const src: number[] = [], init: number[] = [];
    for (let i = 0; i < net.stopCount; i++) if (net.f.stops.walkNode[i] >= 0) { src.push(net.f.stops.walkNode[i]); init.push(net.f.stops.snap[i]); }
    walkDist = inp.walk.shortestPaths(src, init, 700, false).dist;
  }
  const units: Unit[] = [mun, ...inp.sectors];
  const munPop = inp.sectors.reduce((a, s) => a + (s.population ?? 0), 0) || mun.population || 0;
  let popNear = 0, popWalk = 0, popWalkKnown = 0;
  units.forEach((u, ui) => {
    const isMun = u.kind === 'MUNICIPALITY';
    const [a, b, c, d] = bbox(u.geom);
    const inside = net ? stops.filter((p) => p[0] >= a && p[0] <= c && p[1] >= b && p[1] <= d && pointInGeometry(p[0], p[1], u.geom)) : [];
    const routes = new Set<string>();
    inside.forEach((p) => stopRoutes[p[2]].forEach((r) => routes.add(r)));
    if (!net) { ['stops_count', 'stops_per_km2', 'routes_count', 'area_within_500m_stop'].forEach((k) => put(k, u, null, 'NO_DATA', 'Sem rede de transporte carregada.')); }
    else {
      put('stops_count', u, inside.length, 'PARTIAL', 'Apenas pontos das redes com dados importados (linhas metropolitanas ARTESP).');
      put('stops_per_km2', u, u.areaKm2 > 0 ? inside.length / u.areaKm2 : null, 'PARTIAL', 'Apenas redes com dados importados.');
      put('routes_count', u, routes.size, 'PARTIAL', 'Apenas redes com dados importados.');
      const mine = isMun ? grid.map((_, i) => i) : grid.map((_, i) => i).filter((i) => sectorOf[i] === ui - 1);
      const frac = mine.length ? mine.filter((i) => near[i]).length / mine.length : null;
      put('area_within_500m_stop', u, frac == null ? null : frac * 100, 'PARTIAL', mine.length ? 'Linha reta; apenas redes com dados importados.' : 'Setor menor que a grade de amostragem.');
      if (!isMun && frac != null && u.population != null) popNear += u.population * frac;
    }
    if (!isMun) {
      put('population', u, u.population);
      put('population_density', u, u.population != null && u.areaKm2 > 0 ? u.population / u.areaKm2 : null);
      if (walkDist && inp.walk && u.population != null) {
        const pt = interiorPoint(u.geom, grid, sectorOf, ui - 1);
        const node = inp.walk.nearestNode(pt[1], pt[0], 300);
        if (node >= 0) {
          popWalkKnown += u.population;
          const dd = walkDist[node] + haversine(pt[1], pt[0], inp.walk.lat(node), inp.walk.lon(node));
          if (dd <= 500) popWalk += u.population;
        }
      }
    }
    const ck = clippedLength(inp.cycleLines, u.geom);
    put('cycle_km', u, ck, 'OK', 'Mapeamento colaborativo OpenStreetMap.');
    put('cycle_km_per_km2', u, u.areaKm2 > 0 ? ck / u.areaKm2 : null);
    if (isMun) {
      put('population', u, munPop);
      put('population_density', u, u.areaKm2 > 0 ? munPop / u.areaKm2 : null);
      for (const [code, pts] of [['schools_near_stop', inp.schools], ['health_near_stop', inp.health]] as const) {
        const inMun = pts.filter((p) => p[0] >= a && p[0] <= c && p[1] >= b && p[1] <= d && pointInGeometry(p[0], p[1], u.geom));
        put(code, u, net && inMun.length ? (inMun.filter((p) => idx.within(p[0], p[1], 300)).length / inMun.length) * 100 : null, 'PARTIAL',
          `${inMun.length} locais mapeados no OpenStreetMap; apenas redes com dados importados.`);
      }
    }
  });
  // indicadores populacionais do município, calculados após percorrer os setores
  put('pop_within_500m_stop', mun, net && munPop ? (popNear / munPop) * 100 : null, 'PARTIAL', 'Interpolação areal por setor; apenas redes com dados importados.');
  const munPopWalk = walkDist && popWalkKnown ? (popWalk / popWalkKnown) * 100 : null;
  put('pop_walk_500m_stop', mun, munPopWalk, 'PARTIAL', 'Centroide (ponto interior) de cada setor; rede pedonal OpenStreetMap; apenas redes com dados importados.');
  return out;
}

function interiorPoint(g: any, grid: number[][], sectorOf: number[], si: number) {
  const [a, b, c, d] = bbox(g);
  const cx = (a + c) / 2, cy = (b + d) / 2;
  if (pointInGeometry(cx, cy, g)) return [cx, cy];
  let best: number[] | null = null, bd = Infinity;
  grid.forEach((p, i) => { if (sectorOf[i] === si) { const dd = (p[0] - cx) ** 2 + (p[1] - cy) ** 2; if (dd < bd) { bd = dd; best = p; } } });
  if (best) return best;
  const ring = g.type === 'Polygon' ? g.coordinates[0] : g.coordinates[0][0];
  return ring[0];
}
