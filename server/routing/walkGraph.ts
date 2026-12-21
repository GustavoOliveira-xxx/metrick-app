import { haversine, round6 } from '../core/geo.js';
import { MinHeap } from './heap.js';

export const FLAG_STEPS = 1, FLAG_WHEELCHAIR_NO = 2, FLAG_WHEELCHAIR_YES = 4, FLAG_PEDESTRIAN = 8;

export interface Tree { dist: Float32Array; prevEdge: Int32Array; origin: Int32Array }

/** Grafo pedonal compacto (formato MKWG v1 gerado por data/scripts/build_osm.py a partir do OpenStreetMap). */
export class WalkGraph {
  readonly n: number;
  readonly m: number;
  nodeLat!: Int32Array; nodeLon!: Int32Array;
  edgeA!: Int32Array; edgeB!: Int32Array; edgeLenDm!: Int32Array; edgeFlags!: Uint8Array; edgeGeomStart!: Int32Array; edgeGeomCount!: Uint16Array;
  geomLat!: Int32Array; geomLon!: Int32Array;
  adjStart!: Int32Array; adjEdge!: Int32Array;
  private gx0 = 0; private gy0 = 0; private gw = 0; private gh = 0;
  private gridStart!: Int32Array; private gridNodes!: Int32Array;
  private static CELL = 0.001;

  private constructor(n: number, m: number) { this.n = n; this.m = m; }

  static read(buf: Uint8Array): WalkGraph {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const magic = String.fromCharCode(buf[0], buf[1], buf[2], buf[3]);
    if (magic !== 'MKWG') throw new Error('Arquivo não é um grafo pedonal MetriCK (MKWG).');
    let o = 4;
    const version = dv.getInt32(o); o += 4;
    if (version !== 1) throw new Error('Versão de grafo não suportada: ' + version);
    const n = dv.getInt32(o), m = dv.getInt32(o + 4), g = dv.getInt32(o + 8); o += 12;
    if (n <= 0 || m <= 0 || g < 0 || n > 20e6 || m > 40e6) throw new Error('Cabeçalho de grafo inválido.');
    const w = new WalkGraph(n, m);
    w.nodeLat = new Int32Array(n); w.nodeLon = new Int32Array(n);
    for (let i = 0; i < n; i++) { w.nodeLat[i] = dv.getInt32(o); w.nodeLon[i] = dv.getInt32(o + 4); o += 8; }
    w.edgeA = new Int32Array(m); w.edgeB = new Int32Array(m); w.edgeLenDm = new Int32Array(m); w.edgeFlags = new Uint8Array(m);
    w.edgeGeomStart = new Int32Array(m); w.edgeGeomCount = new Uint16Array(m);
    for (let i = 0; i < m; i++) {
      const a = dv.getInt32(o), b = dv.getInt32(o + 4), len = dv.getInt32(o + 8), fl = dv.getUint8(o + 12), gs = dv.getInt32(o + 13), gc = dv.getInt16(o + 17);
      o += 19;
      if (a < 0 || a >= n || b < 0 || b >= n || len <= 0 || gs < 0 || gs + gc > g) throw new Error('Aresta inválida no índice ' + i);
      w.edgeA[i] = a; w.edgeB[i] = b; w.edgeLenDm[i] = len; w.edgeFlags[i] = fl; w.edgeGeomStart[i] = gs; w.edgeGeomCount[i] = gc;
    }
    w.geomLat = new Int32Array(g); w.geomLon = new Int32Array(g);
    for (let i = 0; i < g; i++) { w.geomLat[i] = dv.getInt32(o); w.geomLon[i] = dv.getInt32(o + 4); o += 8; }
    w.index();
    return w;
  }

  private index() {
    const n = this.n, m = this.m;
    const deg = new Int32Array(n + 1);
    for (let i = 0; i < m; i++) { deg[this.edgeA[i]]++; deg[this.edgeB[i]]++; }
    this.adjStart = new Int32Array(n + 1);
    for (let i = 0; i < n; i++) this.adjStart[i + 1] = this.adjStart[i] + deg[i];
    this.adjEdge = new Int32Array(this.adjStart[n]);
    const fill = this.adjStart.slice(0, n);
    for (let i = 0; i < m; i++) { this.adjEdge[fill[this.edgeA[i]]++] = i; this.adjEdge[fill[this.edgeB[i]]++] = i; }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      const cx = this.cellX(this.nodeLon[i] / 1e6), cy = this.cellY(this.nodeLat[i] / 1e6);
      if (cx < minX) minX = cx; if (cx > maxX) maxX = cx; if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
    }
    this.gx0 = minX; this.gy0 = minY; this.gw = maxX - minX + 1; this.gh = maxY - minY + 1;
    const cells = this.gw * this.gh;
    const cnt = new Int32Array(cells + 1);
    for (let i = 0; i < n; i++) cnt[this.cellIndex(this.nodeLon[i] / 1e6, this.nodeLat[i] / 1e6)]++;
    this.gridStart = new Int32Array(cells + 1);
    for (let i = 0; i < cells; i++) this.gridStart[i + 1] = this.gridStart[i] + cnt[i];
    this.gridNodes = new Int32Array(n);
    const gf = this.gridStart.slice(0, cells);
    for (let i = 0; i < n; i++) this.gridNodes[gf[this.cellIndex(this.nodeLon[i] / 1e6, this.nodeLat[i] / 1e6)]++] = i;
  }

  private cellX(lon: number) { return Math.floor(lon / WalkGraph.CELL); }
  private cellY(lat: number) { return Math.floor(lat / WalkGraph.CELL); }
  private cellIndex(lon: number, lat: number) { return (this.cellY(lat) - this.gy0) * this.gw + (this.cellX(lon) - this.gx0); }

  lat(i: number) { return this.nodeLat[i] / 1e6; }
  lon(i: number) { return this.nodeLon[i] / 1e6; }

  /** Nó mais próximo até maxMeters, ou -1. */
  nearestNode(lat: number, lon: number, maxMeters: number): number {
    const r = Math.ceil(maxMeters / 100) + 1;
    const cx = this.cellX(lon) - this.gx0, cy = this.cellY(lat) - this.gy0;
    let best = -1, bestD = maxMeters;
    for (let y = cy - r; y <= cy + r; y++) {
      if (y < 0 || y >= this.gh) continue;
      for (let x = cx - r; x <= cx + r; x++) {
        if (x < 0 || x >= this.gw) continue;
        const c = y * this.gw + x;
        for (let k = this.gridStart[c]; k < this.gridStart[c + 1]; k++) {
          const nd = this.gridNodes[k];
          const d = haversine(lat, lon, this.lat(nd), this.lon(nd));
          if (d < bestD) { bestD = d; best = nd; }
        }
      }
    }
    return best;
  }

  /** Dijkstra multiorigem limitado a maxMeters; avoidSteps exclui escadas (perfil acessível). */
  shortestPaths(sources: number[], initial: number[], maxMeters: number, avoidSteps: boolean): Tree {
    const n = this.n;
    const dist = new Float32Array(n).fill(Infinity), prevEdge = new Int32Array(n).fill(-1), origin = new Int32Array(n).fill(-1);
    const pq = new MinHeap();
    sources.forEach((s, i) => {
      if (s < 0) return;
      if (initial[i] < dist[s]) { dist[s] = initial[i]; origin[s] = i; pq.push(initial[i], s); }
    });
    const { adjStart, adjEdge, edgeA, edgeB, edgeLenDm, edgeFlags } = this;
    while (pq.size) {
      const [d, u] = pq.pop();
      if (d > dist[u] + 1e-3) continue;
      for (let k = adjStart[u]; k < adjStart[u + 1]; k++) {
        const e = adjEdge[k];
        if (avoidSteps && (edgeFlags[e] & FLAG_STEPS)) continue;
        const v = edgeA[e] === u ? edgeB[e] : edgeA[e];
        const dv = dist[u] + edgeLenDm[e] / 10;
        if (dv <= maxMeters && dv < dist[v]) { dist[v] = dv; prevEdge[v] = e; origin[v] = origin[u]; pq.push(dv, v); }
      }
    }
    return { dist, prevEdge, origin };
  }

  /** Geometria [lon, lat] da origem da árvore até o nó. */
  pathTo(t: Tree, target: number): number[][] {
    const rev: number[][] = [[round6(this.lon(target)), round6(this.lat(target))]];
    let v = target, guard = 0;
    while (t.prevEdge[v] >= 0 && guard++ < 1e6) {
      const e = t.prevEdge[v];
      const u = this.edgeA[e] === v ? this.edgeB[e] : this.edgeA[e];
      const gs = this.edgeGeomStart[e], gc = this.edgeGeomCount[e];
      if (this.edgeA[e] === u) for (let i = gc - 1; i >= 0; i--) rev.push([round6(this.geomLon[gs + i] / 1e6), round6(this.geomLat[gs + i] / 1e6)]);
      else for (let i = 0; i < gc; i++) rev.push([round6(this.geomLon[gs + i] / 1e6), round6(this.geomLat[gs + i] / 1e6)]);
      rev.push([round6(this.lon(u)), round6(this.lat(u))]);
      v = u;
    }
    return rev.reverse();
  }

  stepsOnPath(t: Tree, target: number): number {
    let v = target, steps = 0, guard = 0;
    while (t.prevEdge[v] >= 0 && guard++ < 1e6) {
      const e = t.prevEdge[v];
      if (this.edgeFlags[e] & FLAG_STEPS) steps++;
      v = this.edgeA[e] === v ? this.edgeB[e] : this.edgeA[e];
    }
    return steps;
  }
}
