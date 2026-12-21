/**
 * Pipeline de dados: baixa o GTFS oficial (ARTESP por padrão), valida e gera a rede compacta usada pelas funções
 * (data/runtime/transit-<fonte>.json.gz) e atualiza data/runtime/manifest.json.
 * Uso: npm run data:transit -- [--zip caminho.zip] [--source ARTESP_GTFS] [--network ARTESP] [--url URL]
 */
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { gzipSync } from 'node:zlib';
import { buildNetwork } from '../server/data/gtfsBuild.js';
import { WalkGraph } from '../server/routing/walkGraph.js';
import { config } from '../server/core/config.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ART = join(ROOT, 'data/artifacts'), RT = join(ROOT, 'data/runtime');
const arg = (k: string) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : undefined; };
const ARTESP_API = 'https://dadosabertos.artesp.sp.gov.br/api/3/action/package_show?id=gtfs';

async function resolveArtesp(): Promise<{ url: string; modified: string }> {
  const r = await fetch(ARTESP_API, { headers: { 'User-Agent': 'MetriCK/1.0' } });
  if (!r.ok) throw new Error('Portal ARTESP respondeu HTTP ' + r.status);
  const j: any = await r.json();
  const res = (j.result?.resources ?? []).filter((x: any) => String(x.url).toLowerCase().endsWith('.zip'))
    .sort((a: any, b: any) => String(b.last_modified ?? b.created).localeCompare(String(a.last_modified ?? a.created)));
  if (!res.length) throw new Error('Nenhum GTFS (.zip) no conjunto de dados da ARTESP.');
  return { url: res[0].url, modified: new Date((res[0].last_modified ?? res[0].created) + 'Z').toISOString() };
}

async function main() {
  const source = arg('source') ?? 'ARTESP_GTFS', network = arg('network') ?? 'ARTESP';
  let zip = arg('zip'), url = arg('url') ?? '', collectedAt = new Date().toISOString();
  if (!zip) {
    if (!url) { const a = await resolveArtesp(); url = a.url; collectedAt = a.modified; }
    zip = join(tmpdir(), `gtfs-${Date.now()}.zip`);
    console.log('Baixando', url);
    const r = await fetch(url, { headers: { 'User-Agent': 'MetriCK/1.0' } });
    if (!r.ok || !r.body) throw new Error('Download respondeu HTTP ' + r.status);
    await pipeline(Readable.fromWeb(r.body as any), createWriteStream(zip));
  }
  const extent = JSON.parse(readFileSync(join(ART, 'routing_extent.json'), 'utf8')).bbox;
  const munList = JSON.parse(readFileSync(join(ART, 'municipalities.json'), 'utf8')).municipalities as { code: string; name: string }[];
  const municipalities = munList.filter((m) => existsSync(join(ART, `municipio_${m.code}.geojson`)))
    .map((m) => ({ code: m.code, name: m.name, geometry: JSON.parse(readFileSync(join(ART, `municipio_${m.code}.geojson`), 'utf8')).geometry }));
  const pilot = municipalities.find((m) => m.code === '3552809')!;
  const walkBuf = readFileSync(join(ART, 'walk_graph.bin'));
  const walk = WalkGraph.read(walkBuf);
  const t0 = Date.now();
  const r = await buildNetwork({
    zipPath: zip, sourceCode: source, network, sourceUrl: url || zip, collectedAt, extent, pilotBoundary: pilot.geometry, municipalities, walk,
    walkChecksum: createHash('sha256').update(walkBuf).digest('hex'), transferRadiusMeters: config.transit.transferRadiusMeters, walkSpeedMps: config.transit.walkSpeedMps,
  });
  console.log(`Processado em ${((Date.now() - t0) / 1000).toFixed(1)} s`, r.stats);
  r.warnings.forEach((w) => console.warn('Aviso:', w));
  if (r.errors.length || !r.file) { r.errors.forEach((e) => console.error('Erro:', e)); process.exit(1); }
  mkdirSync(RT, { recursive: true });
  const name = `transit-${source.toLowerCase().replace(/_gtfs$/, '')}.json.gz`;
  const gz = gzipSync(JSON.stringify(r.file), { level: 9 });
  writeFileSync(join(RT, name), gz);
  const manPath = join(RT, 'manifest.json');
  const man = existsSync(manPath) ? JSON.parse(readFileSync(manPath, 'utf8')) : { transit: {} };
  man.transit = man.transit ?? {};
  man.transit[source] = { file: name, bytes: gz.length, checksum: r.file.source.checksum, sourceUrl: url, collectedAt, generatedAt: r.file.generatedAt,
    calendarStart: r.file.calendarStart, calendarEnd: r.file.calendarEnd, stats: r.stats, warnings: r.warnings };
  writeFileSync(manPath, JSON.stringify(man, null, 2) + '\n');
  console.log(`Gerado ${name} (${(gz.length / 1e6).toFixed(1)} MB)`);
}

main().catch((e) => { console.error(e); process.exit(1); });
