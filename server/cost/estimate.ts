import { ApiError } from '../core/errors.js';
import type { JourneyQuery } from '../core/types.js';
import { nowLocal } from '../core/time.js';
import { extentContaining, municipalityAt } from '../catalog/regions.js';
import { bikeOwnCost, bikeShareCost, rideHailCost, taxiCost, vehicleCost, walkCost, type RoadTrip } from './costs.js';
import { parseQuery } from '../journey/service.js';

/**
 * POST /api/v1/costs/estimate: custo de uma modalidade a partir de medidas já conhecidas (distância, duração), hora e região.
 * Mesmas fórmulas do comparador. Coletivo exige a sequência de linhas, por isso é calculado no comparador.
 */
const MODES = ['WALK', 'BIKE', 'BIKE_SHARE', 'CAR', 'MOTO', 'EV', 'RIDE_HAIL', 'MOTO_APP', 'TAXI'];

export async function estimateCost(b: any) {
  const mode = String(b?.mode ?? '').toUpperCase();
  if (!MODES.includes(mode)) throw ApiError.validation(`Modalidade inválida. Use uma de: ${MODES.join(', ')}. O coletivo é calculado em /journeys/compare.`);
  const dist = Number(b.distanceMeters), dur = Number(b.durationSeconds);
  if (!(dist > 0 && dist <= 300_000)) throw ApiError.validation('Distância (distanceMeters) obrigatória, entre 1 e 300.000 m.');
  if (!(dur > 0 && dur <= 12 * 3600)) throw ApiError.validation('Duração (durationSeconds) obrigatória, entre 1 s e 12 h.');
  const at = typeof b.at === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(b.at) ? b.at.slice(0, 16) + ':00' : nowLocal();
  const point = b.origin && Number.isFinite(Number(b.origin.lat)) ? { lat: Number(b.origin.lat), lon: Number(b.origin.lon) } : null;
  const region = point ? await extentContaining(point.lat, point.lon) : null;
  if (point && !region) throw ApiError.outOfCoverage('O ponto informado está fora da área atendida pelo MetriCK.');
  const mun = point ? await municipalityAt(point.lat, point.lon) : null;
  const pseudo: JourneyQuery = parseQuery({ origin: point ?? { lat: 0, lon: 0 }, destination: b.destination ?? point ?? { lat: 0, lon: 0 }, vehiclePreferences: b.vehiclePreferences,
    rideHail: b.rideHail, parkingCost: b.parkingCost, tollCost: b.tollCost, includeEconomicCost: b.includeEconomicCost, passengers: b.passengers });
  const t: RoadTrip = { distanceMeters: Math.round(dist), durationSeconds: Math.round(dur), hasToll: typeof b.hasToll === 'boolean' ? b.hasToll : null,
    originMunicipality: mun?.code ?? b.municipalityCode ?? null, fallbackMunicipality: region?.municipalityCode ?? null, departure: at, regionId: region?.id ?? null };
  if (b.destination && (mode === 'RIDE_HAIL' || mode === 'MOTO_APP')) {
    t.destinationMunicipality = (await municipalityAt(pseudo.destination.lat, pseudo.destination.lon))?.code ?? null;
  }
  const r = mode === 'WALK' ? walkCost() : mode === 'BIKE' ? bikeOwnCost(pseudo, t.distanceMeters) : mode === 'BIKE_SHARE' ? await bikeShareCost(t)
    : mode === 'TAXI' ? await taxiCost(t) : mode === 'RIDE_HAIL' ? await rideHailCost('CAR_STANDARD', t, pseudo)
    : mode === 'MOTO_APP' ? await rideHailCost('MOTO', t, { ...pseudo, rideHail: undefined }) : await vehicleCost(mode as 'CAR' | 'MOTO' | 'EV', t, pseudo);
  return { mode, at, regionCode: region?.code ?? null, cost: r.cost, emissionsKgCo2: r.emissionsKgCo2 == null ? null : Math.round(r.emissionsKgCo2 * 100) / 100,
    emissionsNote: r.emissionsNote };
}
