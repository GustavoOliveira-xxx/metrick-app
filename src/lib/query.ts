import type { CompareQuery, Place } from './types';
import { prefs } from './local';

/** Consulta compartilhável por link (apenas origem, destino, horário e modos; nunca preferências privadas). */
export function encodeShare(q: CompareQuery) {
  const p = new URLSearchParams();
  const pl = (x: Place) => `${x.lat.toFixed(5)},${x.lon.toFixed(5)}${x.label ? ',' + x.label : ''}`;
  p.set('o', pl(q.origin)); p.set('d', pl(q.destination));
  if (q.departureAt) p.set('t', q.departureAt);
  if (q.modes?.length) p.set('m', q.modes.join(','));
  return p.toString();
}
export function decodeShare(s: URLSearchParams): Partial<CompareQuery> {
  const pl = (v: string | null): Place | undefined => {
    if (!v) return undefined;
    const [lat, lon, ...rest] = v.split(',');
    const a = Number(lat), b = Number(lon);
    return Number.isFinite(a) && Number.isFinite(b) ? { lat: a, lon: b, label: rest.join(',') || undefined } : undefined;
  };
  return { origin: pl(s.get('o')), destination: pl(s.get('d')), departureAt: s.get('t') ?? undefined, modes: s.get('m')?.split(',').filter(Boolean) };
}
export interface Settings { modes: string[]; payment: string; vehicle: Record<string, any>; history: boolean }
export const DEFAULT_MODES = ['WALK', 'BIKE', 'CAR', 'MOTO', 'TRANSIT', 'RIDE_HAIL', 'MOTO_APP', 'TAXI', 'RIDE_HAIL_TRANSIT'];
export const ALL_MODES = ['WALK', 'BIKE', 'BIKE_SHARE', 'CAR', 'MOTO', 'EV', 'TRANSIT', 'RIDE_HAIL', 'MOTO_APP', 'TAXI', 'WHEELCHAIR', 'RIDE_HAIL_TRANSIT'];
export const settings = {
  modes: () => prefs.get<string[]>('modes', DEFAULT_MODES),
  payment: () => prefs.get<string>('payment', 'CARD'),
  vehicle: () => prefs.get<Record<string, any>>('vehicle', {}),
  history: () => prefs.get<boolean>('history', false),
};
