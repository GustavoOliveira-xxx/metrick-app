/**
 * Migração e carga inicial idempotentes (executadas no build da Vercel e localmente com `npm run db:migrate`).
 * 1) aplica db/migrations/*.sql ainda não aplicados; 2) cria regiões de data/seed/regions.json que não existirem;
 * 3) importa e ativa os artefatos de dados reais de data/artifacts (só quando são mais novos que a versão ativa);
 * 4) registra a rede GTFS publicada; 5) cria o administrador inicial a partir de variáveis de ambiente; 6) calcula indicadores.
 * Sem DATABASE_URL, apenas avisa e termina sem erro (o site estático continua publicável).
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../server/core/config.js';
import { db, hasDb, one, q } from '../server/core/db.js';
import { activateDataset, importDataset, LAYER_META, registerTransitFromManifest } from '../server/admin/datasets.js';
import { ensureInitialAdmin } from '../server/admin/auth.js';
import { runIndicators } from '../server/indicators/service.js';
import { runtime } from '../server/routing/runtime.js';

const ROOT = process.cwd();
const ART = join(ROOT, 'data/artifacts');
const readJson = (f: string) => JSON.parse(readFileSync(join(ART, f), 'utf8'));
const log = (...a: unknown[]) => console.log('[migrate]', ...a);

async function migrations() {
  await q(`CREATE TABLE IF NOT EXISTS schema_migration (name TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  const dir = join(ROOT, 'db/migrations');
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
    const sql = readFileSync(join(dir, f), 'utf8');
    const sum = createHash('sha256').update(sql).digest('hex');
    const done = await one(`SELECT checksum FROM schema_migration WHERE name = $1`, [f]);
    if (done) { if (done.checksum !== sum) log(`AVISO: ${f} mudou depois de aplicada; crie uma nova migração em vez de editar.`); continue; }
    const c = await db().connect();
    try {
      await c.query('BEGIN');
      await c.query(sql);
      await c.query(`INSERT INTO schema_migration(name, checksum) VALUES ($1,$2)`, [f, sum]);
      await c.query('COMMIT');
      log('aplicada', f);
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  }
}

/** Importa um artefato e ativa se não houver versão ativa mais recente da mesma fonte/recorte. */
async function seed(kind: string, sourceCode: string, subject: string, regionId: number | null, data: any, collectedAt: string | null, sourceUrl: string | null, label: string) {
  const res = await importDataset({ kind, sourceCode, subject, regionId, data, collectedAt, sourceUrl, label });
  if (res.status === 'REJECTED') { log(`REJEITADO ${kind} ${subject}:`, res.errors.slice(0, 3).join('; ')); return; }
  const active = await one(`SELECT dv.id, dv.collected_at FROM dataset_version dv JOIN data_source s ON s.id = dv.source_id WHERE dv.kind = $1 AND s.code = $2 AND dv.subject = $3
      AND COALESCE(dv.region_id,0) = COALESCE($4,0) AND dv.status = 'ACTIVE'`, [kind, sourceCode, subject, regionId]);
  if (active?.id === res.datasetVersionId) return;
  if (active && collectedAt && active.collected_at && new Date(active.collected_at) >= new Date(collectedAt)) { log(`mantida versão ativa mais recente de ${kind} ${subject}`); return; }
  await activateDataset(res.datasetVersionId);
  log(`ativado ${kind} ${subject || sourceCode} (${JSON.stringify(res.stats)})`);
}

async function main() {
  if (!hasDb()) { log('DATABASE_URL não definida: migração ignorada.'); return; }
  await migrations();

  // territórios (IBGE)
  const muns = readJson('municipalities.json');
  const popByCode = new Map<string, number>(muns.municipalities.map((m: any) => [m.code, m.population2022]));
  const munFeatures = readdirSync(ART).filter((f) => /^municipio_\d{7}\.geojson$/.test(f)).map((f) => {
    const ft = readJson(f);
    return { type: 'Feature', geometry: ft.geometry, properties: { code: ft.properties.code, name: ft.properties.name, population: popByCode.get(ft.properties.code) ?? null } };
  });
  const ibgeDate = '2023-12-01T00:00:00Z';
  const ibgeUrl = 'https://www.ibge.gov.br/geociencias/organizacao-do-territorio/estrutura-territorial/26565-malhas-de-setores-censitarios-divisoes-intramunicipais.html';
  await seed('TERRITORY', 'IBGE_MALHAS', 'MUNICIPALITY', null, { type: 'FeatureCollection', features: munFeatures }, ibgeDate, ibgeUrl, 'Municípios IBGE (malha e Censo 2022)');
  for (const f of readdirSync(ART).filter((x) => /^setores_\d{7}\.geojson$/.test(x)))
    await seed('TERRITORY', 'IBGE_MALHAS', 'CENSUS_SECTOR', null, readJson(f), ibgeDate, ibgeUrl, `Setores censitários 2022 ${f.slice(8, 15)}`);

  // regiões iniciais
  const seedRegions = JSON.parse(readFileSync(join(ROOT, 'data/seed/regions.json'), 'utf8')).regions;
  for (const r of seedRegions) {
    if (await one(`SELECT id FROM region WHERE code = $1`, [r.code])) continue;
    const mun = await one(`SELECT geom FROM territory_unit WHERE kind = 'MUNICIPALITY' AND code = $1`, [r.municipalityCode]);
    const ext = r.routingExtentFile && existsSync(join(ART, r.routingExtentFile)) ? readJson(r.routingExtentFile).bbox : null;
    let centroid = null;
    if (mun?.geom) { const ring = mun.geom.type === 'Polygon' ? mun.geom.coordinates[0] : mun.geom.coordinates[0][0]; centroid = [ring.reduce((a: number, p: number[]) => a + p[0], 0) / ring.length, ring.reduce((a: number, p: number[]) => a + p[1], 0) / ring.length]; }
    await q(`INSERT INTO region(code, name, municipality_code, status, is_pilot, boundary, routing_extent, centroid, config, coverage_notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [r.code, r.name, r.municipalityCode, r.status, r.isPilot, mun?.geom ? JSON.stringify(mun.geom) : null, ext ? JSON.stringify(ext) : null, centroid ? JSON.stringify(centroid) : null,
        JSON.stringify(r.config ?? {}), r.coverageNotes ?? null]);
    log('região criada', r.code);
  }
  const pilot = await one(`SELECT id FROM region WHERE is_pilot ORDER BY id LIMIT 1`);
  const pilotId: number | null = pilot?.id ?? null;

  if (pilotId != null) {
    const refs = JSON.parse(readFileSync(join(ROOT, 'data/seed/cost-references.json'), 'utf8'));
    for (const ref of refs) {
      await q(`INSERT INTO cost_parameter_version(method_code,region_id,version,params,evidence_type,source,valid_from,valid_to,status,published_at)
        SELECT $1::varchar(48),$2::bigint,1,$3::jsonb,'REFERENCE',$4::text,DATE '2026-12-21',$5::date,'PUBLISHED',now()
        WHERE NOT EXISTS (SELECT 1 FROM cost_parameter_version WHERE method_code=$1::varchar(48) AND (region_id=$2::bigint OR region_id IS NULL))
        ON CONFLICT DO NOTHING`, [ref.method,pilotId,JSON.stringify(ref.params),ref.source,ref.until ?? null]);
    }
  }

  // camadas (OpenStreetMap)
  const osmDate = (() => { try { return readJson('routing_extent.json').osmDate ?? null; } catch { return null; } })();
  for (const f of readdirSync(ART).filter((x) => /^layer_[a-z0-9_-]+\.geojson$/.test(x))) {
    const code = f.slice(6, -8);
    await seed('LAYER', 'OSM', code, pilotId, readJson(f), osmDate, 'https://www.openstreetmap.org/copyright', `${LAYER_META[code]?.[0] ?? code} (OpenStreetMap)`);
  }
  // tarifas (EMTU) e combustíveis (ANP)
  if (existsSync(join(ART, 'emtu_fares.json'))) {
    const e = readJson('emtu_fares.json');
    await seed('FARE_TABLE', 'EMTU_FARES', '', pilotId, e, e.collectedAt, 'https://www.emtu.sp.gov.br/sistemas/linha/buscanumero.htm', `EMTU linhas ${String(e.collectedAt).slice(0, 10)}`);
  }
  if (existsSync(join(ART, 'anp_prices.json'))) {
    const a = readJson('anp_prices.json');
    await seed('FUEL_PRICES', 'ANP_LPC', '', null, a, a.collectedAt, a.sourceUrl, `ANP ${a.prices?.[0]?.periodStart ?? ''} a ${a.prices?.[0]?.periodEnd ?? ''}`);
  }
  // rede GTFS publicada com o código
  const rt = runtime();
  await registerTransitFromManifest(rt.manifest, pilotId);
  // administrador inicial
  await ensureInitialAdmin((m) => log(m));
  // indicadores: recalcula quando não há cálculo ativo ou quando os dados de entrada mudaram
  const active = await one(`SELECT inputs FROM indicator_run WHERE active LIMIT 1`);
  const transitSig = JSON.stringify(Object.fromEntries(Object.entries(rt.manifest.transit).map(([k, v]) => [k, v.checksum.slice(0, 12)])));
  const prevSig = active ? JSON.stringify(Object.fromEntries(Object.entries(active.inputs?.transit ?? {}).map(([k, v]: [string, any]) => [k, v.checksum]))) : null;
  if (!active || prevSig !== transitSig || active.inputs?.walkGraph !== rt.walkChecksum?.slice(0, 12)) {
    const r = await runIndicators();
    log(`indicadores calculados: ${r.values} valores em ${r.inputs.ms} ms`);
  }
  log('concluído; administrador inicial', config.admin.initialUsername ? 'configurado por variável de ambiente' : 'não configurado');
}

main().then(() => (hasDb() ? db().end() : undefined)).catch(async (e) => {
  console.error('[migrate] falhou:', e);
  if (hasDb()) await db().end().catch(() => {});
  process.exit(1);
});
