import { hasDb, q } from '../core/db.js';

/** Preços médios semanais de combustível (ANP/LPC) da versão ativa, por município. */
export const FUEL_PRODUCTS: Record<string, string> = {
  GASOLINA_COMUM: 'GASOLINA COMUM', GASOLINA_ADITIVADA: 'GASOLINA ADITIVADA', ETANOL: 'ETANOL HIDRATADO', DIESEL_S10: 'OLEO DIESEL S10', DIESEL: 'OLEO DIESEL', GNV: 'GNV',
};

export interface FuelPrice { municipalityCode: string; municipalityName: string; product: string; unit: string; mean: number; min: number | null; max: number | null;
  stations: number | null; periodStart: string; periodEnd: string; sourceUrl: string | null }

const cache = new Map<string, { at: number; v: FuelPrice | null }>();
export function invalidateFuel() { cache.clear(); }

export async function fuelPrice(municipalityCode: string | null, fuelCode: string): Promise<FuelPrice | null> {
  const product = FUEL_PRODUCTS[fuelCode];
  if (!product || !municipalityCode || !hasDb()) return null;
  const key = municipalityCode + ':' + product;
  const c = cache.get(key);
  if (c && Date.now() - c.at < 600_000) return c.v;
  const r = (await q(`SELECT f.municipality_code, t.name, f.product, f.unit, f.mean_price, f.min_price, f.max_price, f.stations, f.period_start, f.period_end, dv.source_url
      FROM fuel_price f JOIN dataset_version dv ON dv.id = f.dataset_version_id AND dv.status = 'ACTIVE'
      LEFT JOIN territory_unit t ON t.kind = 'MUNICIPALITY' AND t.code = f.municipality_code
      WHERE f.municipality_code = $1 AND f.product = $2 AND f.mean_price IS NOT NULL ORDER BY f.period_end DESC LIMIT 1`, [municipalityCode, product]))[0];
  const v = r ? { municipalityCode: r.municipality_code, municipalityName: r.name ?? r.municipality_code, product: r.product, unit: r.unit, mean: Number(r.mean_price),
    min: r.min_price == null ? null : Number(r.min_price), max: r.max_price == null ? null : Number(r.max_price), stations: r.stations, periodStart: r.period_start,
    periodEnd: r.period_end, sourceUrl: r.source_url } : null;
  cache.set(key, { at: Date.now(), v });
  return v;
}

export async function allFuelPrices() {
  if (!hasDb()) return [];
  return q(`SELECT f.municipality_code, t.name AS municipality, f.product, f.unit, f.mean_price, f.min_price, f.max_price, f.stations, f.period_start, f.period_end
      FROM fuel_price f JOIN dataset_version dv ON dv.id = f.dataset_version_id AND dv.status = 'ACTIVE'
      LEFT JOIN territory_unit t ON t.kind = 'MUNICIPALITY' AND t.code = f.municipality_code ORDER BY t.name, f.product`);
}
