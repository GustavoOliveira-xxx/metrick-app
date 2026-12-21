import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { haversine } from '../core/geo.js';
import { config } from '../core/config.js';
import { TransitNetwork, type NetworkFile } from './network.js';
import { WalkGraph } from './walkGraph.js';

/** Raiz dos arquivos de dados empacotados com a função (data/). */
export const DATA_DIR = process.env.METRICK_DATA_DIR || join(process.cwd(), 'data');

export interface Manifest {
  transit: Record<string, { file: string; bytes: number; checksum: string; sourceUrl: string; collectedAt: string; generatedAt: string; calendarStart: string | null;
    calendarEnd: string | null; stats: Record<string, unknown>; warnings: string[] }>;
}

let walk: WalkGraph | null = null, walkChecksum: string | null = null, net: TransitNetwork | null = null, manifest: Manifest | null = null;
let loadError: string | null = null, loadedAt: string | null = null;

/** Carrega uma vez por instância (as instâncias ativas são reaproveitadas entre requisições). */
export function ensureLoaded() {
  if (loadedAt) return;
  const t0 = Date.now();
  try {
    const wp = join(DATA_DIR, 'artifacts/walk_graph.bin');
    if (existsSync(wp)) {
      const buf = readFileSync(wp);
      walk = WalkGraph.read(buf);
      walkChecksum = createHash('sha256').update(buf).digest('hex');
    }
    const mp = join(DATA_DIR, 'runtime/manifest.json');
    manifest = existsSync(mp) ? JSON.parse(readFileSync(mp, 'utf8')) : { transit: {} };
    const combined = join(DATA_DIR, 'runtime/combined-build.json.gz');
    if (existsSync(combined)) {
      const packed = JSON.parse(gunzipSync(readFileSync(combined)).toString('utf8'));
      if (packed.manifest === JSON.stringify(manifest!.transit) && packed.file.walkChecksum === walkChecksum) {
        net = new TransitNetwork(packed.file);
        return;
      }
    }
    const files = Object.values(manifest!.transit).map((t) => JSON.parse(gunzipSync(readFileSync(join(DATA_DIR, 'runtime', t.file))).toString('utf8')) as NetworkFile);
    if (files.length) net = new TransitNetwork(files.length === 1 ? files[0] : merge(files, walk));
    loadError = null;
  } catch (e: any) {
    loadError = 'Falha ao carregar dados de roteamento: ' + e.message;
    console.error(loadError);
  }
  loadedAt = new Date().toISOString();
  console.log(`Dados de roteamento carregados em ${Date.now() - t0} ms`);
}

export function runtime() {
  ensureLoaded();
  return { walk, walkChecksum, net, manifest: manifest ?? { transit: {} }, loadError, loadedAt };
}

/** Combina várias redes (ex.: ARTESP + SPTrans) e cria transferências a pé entre pontos de redes diferentes. */
function merge(files: NetworkFile[], g: WalkGraph | null): NetworkFile {
  const base: NetworkFile = JSON.parse(JSON.stringify(files[0]));
  const feedOf: number[] = base.stops.id.map(() => 0);
  for (let fi = 1; fi < files.length; fi++) {
    const f = files[fi];
    const so = base.stops.id.length, ro = base.routes.length, sho = base.shapes.length, svo = base.services.length;
    base.stops.id.push(...f.stops.id.map((x) => `${f.source.code}:${x}`));
    base.stops.name.push(...f.stops.name); base.stops.lat.push(...f.stops.lat); base.stops.lon.push(...f.stops.lon); base.stops.mun.push(...f.stops.mun);
    base.stops.walkNode.push(...f.stops.walkNode); base.stops.snap.push(...f.stops.snap);
    base.stops.transfers.push(...f.stops.transfers.map((t) => t.map((v, i) => (i % 3 === 0 ? v + so : v))));
    f.stops.id.forEach(() => feedOf.push(fi));
    base.calendarEnd = [base.calendarEnd, f.calendarEnd].filter(Boolean).sort().pop() ?? null;
    base.calendarStart = [base.calendarStart, f.calendarStart].filter(Boolean).sort()[0] ?? null;
    base.hasCalendarDates &&= f.hasCalendarDates;
    base.routes.push(...f.routes.map(r => ({ ...r, agency: f.source.code + ':' + r.agency })));
    base.shapes.push(...f.shapes);
    base.services.push(...f.services);
    base.agencies.push(...f.agencies.map(a => ({ ...a, id: f.source.code + ':' + a.id })));
    base.patterns.push(...f.patterns.map((p) => ({ ...p, route: p.route + ro, shape: p.shape >= 0 ? p.shape + sho : -1, stops: p.stops.map((s) => s + so),
      tripSvc: p.tripSvc.map((s) => (s >= 0 ? s + svo : -1)) })));
    base.warnings.push(...f.warnings);
  }
  if (g) {
    const R = config.transit.transferRadiusMeters, n = base.stops.id.length;
    for (let i = 0; i < n; i++) {
      const ni = base.stops.walkNode[i];
      if (ni < 0) continue;
      let tree: ReturnType<WalkGraph['shortestPaths']> | null = null;
      for (let j = 0; j < n; j++) {
        if (feedOf[j] === feedOf[i] || base.stops.walkNode[j] < 0) continue;
        if (haversine(base.stops.lat[i], base.stops.lon[i], base.stops.lat[j], base.stops.lon[j]) > R) continue;
        tree ??= g.shortestPaths([ni], [base.stops.snap[i]], R, false);
        const d = tree.dist[base.stops.walkNode[j]];
        if (!Number.isFinite(d)) continue;
        const m = Math.round(d + base.stops.snap[j]);
        if (m <= R) base.stops.transfers[i].push(j, Math.round(m / config.transit.walkSpeedMps), m);
      }
    }
  }
  base.source = { ...base.source, code: files.map((f) => f.source.code).join('+') };
  return base;
}
