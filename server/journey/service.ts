import { config } from '../core/config.js';
import { ApiError } from '../core/errors.js';
import { haversine, round6 } from '../core/geo.js';
import { holidayName } from '../core/holidays.js';
import { addSeconds, diffSeconds, nowLocal } from '../core/time.js';
import type { CostBreakdown, JourneyAlternative, JourneyLeg, JourneyQuery, ModeStatus, Place } from '../core/types.js';
import { inc } from '../core/usage.js';
import { Breakdown } from '../cost/breakdown.js';
import { bikeOwnCost, bikeShareCost, rideHailCost, taxiCost, transitCost, vehicleCost, walkCost, type CostResult, type RoadTrip } from '../cost/costs.js';
import { integrationsFor, quoteFares } from '../cost/fares.js';
import { toCents } from '../core/money.js';
import { directions, matrixFrom, orsConfigured, OrsUnavailable, type OrsRoute } from '../routing/ors.js';
import { runtime } from '../routing/runtime.js';
import { planTransit, type ExternalAccess, type PlanResult } from '../routing/transitPlanner.js';
import { boundaryContaining, extentContaining, municipalityAt, type Region } from '../catalog/regions.js';
import { noticesForRoutes } from '../community/notices.js';

/**
 * Fluxo da comparação: validar entrada e região → meios viáveis → consultar só perfis suportados, respeitando cotas →
 * normalizar respostas reais → combinar etapas conectadas → custear por etapa e integração → classificar certeza → ordenar.
 * Modos sem dados ficam indisponíveis com motivo; nunca simulados.
 */
export const ALL_MODES = ['WALK', 'BIKE', 'BIKE_SHARE', 'CAR', 'MOTO', 'EV', 'TRANSIT', 'RIDE_HAIL', 'MOTO_APP', 'TAXI', 'WHEELCHAIR', 'RIDE_HAIL_TRANSIT'] as const;
const ROAD = ['CAR', 'MOTO', 'EV', 'RIDE_HAIL', 'MOTO_APP', 'TAXI'];
const PAYMENTS = ['CARD', 'VALE_TRANSPORTE', 'NO_INTEGRATION'];

interface Ctx { q: JourneyQuery; region: Region; when: string; originMun: string | null; pilotMun: string | null; passengers: number; modes: Set<string>; fullCoverage: boolean }
class Collector {
  alts: JourneyAlternative[] = [];
  status = new Map<string, ModeStatus>();
  warnings: string[] = [];
  unavailable(mode: string, msg: string) { this.status.set(mode, { mode, status: 'UNAVAILABLE', message: msg }); }
  noPrice(mode: string, msg: string) { this.status.set(mode, { mode, status: 'NO_PRICE', message: msg }); }
  ok(mode: string) { if (!this.status.has(mode)) this.status.set(mode, { mode, status: 'OK', message: null }); }
}

const fmtKm = (m: number) => (m / 1000).toFixed(1).replace('.', ',');
const label = (p: Place, fb: string) => (p.label && p.label.trim() ? p.label.trim().slice(0, 160) : fb);

function validPoint(p: any, name: string): Place {
  const lat = Number(p?.lat), lon = Number(p?.lon);
  if (!p || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw ApiError.validation(`${name}: coordenadas inválidas.`);
  return { lat, lon, label: typeof p.label === 'string' ? p.label.slice(0, 160) : undefined };
}
const optNum = (v: any, name: string, min: number, max: number) => {
  if (v == null || v === '') return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw ApiError.validation(`${name}: valor fora do intervalo aceito (${min} a ${max}).`);
  return n;
};

/** Valida e normaliza a consulta (nada é persistido). */
export function parseQuery(b: any): JourneyQuery {
  if (!b || typeof b !== 'object') throw ApiError.validation('Corpo da requisição inválido.');
  const vp = b.vehiclePreferences ?? {};
  const rh = b.rideHail ?? {};
  const q: JourneyQuery = {
    requestId: typeof b.requestId === 'string' ? b.requestId.slice(0, 64) : undefined,
    origin: validPoint(b.origin, 'Origem'), destination: validPoint(b.destination, 'Destino'),
    departureAt: typeof b.departureAt === 'string' ? b.departureAt : undefined,
    modes: Array.isArray(b.modes) ? b.modes.map((m: any) => String(m).toUpperCase()) : undefined,
    paymentCondition: b.paymentCondition ?? undefined,
    parkingCost: optNum(b.parkingCost, 'Estacionamento', 0, 1000), tollCost: optNum(b.tollCost, 'Pedágio', 0, 1000),
    passengers: optNum(b.passengers, 'Pessoas', 1, 8), includeEconomicCost: b.includeEconomicCost === true, wheelchair: b.wheelchair === true,
    vehiclePreferences: {
      carKmPerLiter: optNum(vp.carKmPerLiter, 'Consumo do carro', 1, 60), carFuel: vp.carFuel ?? undefined,
      motoKmPerLiter: optNum(vp.motoKmPerLiter, 'Consumo da moto', 5, 100), motoFuel: vp.motoFuel ?? undefined,
      fuelPricePerLiter: optNum(vp.fuelPricePerLiter, 'Preço do combustível', 0.5, 30),
      evKwhPerKm: optNum(vp.evKwhPerKm, 'Consumo do elétrico', 0.03, 1), evPricePerKwh: optNum(vp.evPricePerKwh, 'Preço da energia', 0.1, 10),
      evChargingLoss: optNum(vp.evChargingLoss, 'Perdas de carregamento', 0, 0.5), economicCostPerKm: optNum(vp.economicCostPerKm, 'Custo econômico por km', 0, 20),
    },
    rideHail: {
      quoteAmount: optNum(rh.quoteAmount, 'Cotação', 1, 2000), quoteObservedAt: typeof rh.quoteObservedAt === 'string' ? rh.quoteObservedAt.slice(0, 32) : undefined,
      simBase: optNum(rh.simBase, 'Tarifa base', 0, 100), simPerKm: optNum(rh.simPerKm, 'Valor por km', 0, 50), simPerMin: optNum(rh.simPerMin, 'Valor por minuto', 0, 20),
      simMinimum: optNum(rh.simMinimum, 'Valor mínimo', 0, 200),
    },
  };
  if (q.passengers != null) q.passengers = Math.round(q.passengers);
  if (q.paymentCondition && !PAYMENTS.includes(q.paymentCondition)) throw ApiError.validation('Condição de pagamento inválida.');
  return q;
}

function parseWhen(s?: string) {
  if (!s || !s.trim()) return nowLocal().slice(0, 16) + ':00';
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(s.trim());
  if (!m || Number(m[2]) > 23 || Number(m[3]) > 59 || isNaN(Date.parse(m[1] + 'T00:00:00Z'))) throw ApiError.validation('Data/hora de partida inválida. Use o formato AAAA-MM-DDTHH:MM.');
  return `${m[1]}T${m[2]}:${m[3]}:00`;
}

function enabledModes(r: Region): Set<string> {
  const list = r.config?.enabledModes;
  if (!Array.isArray(list) || !list.length) return new Set(ALL_MODES);
  const out = new Set<string>(list.map(String));
  if (out.has('RIDE_HAIL')) { out.add('RIDE_HAIL_TRANSIT'); out.add('MOTO_APP'); }
  if (out.has('BIKE')) out.add('BIKE_SHARE');
  return out;
}

export async function compare(q: JourneyQuery) {
  const { origin: o, destination: d } = q;
  if (haversine(o.lat, o.lon, d.lat, d.lon) < 30) throw ApiError.validation('Origem e destino estão praticamente no mesmo lugar.');
  const [rO, rD] = await Promise.all([extentContaining(o.lat, o.lon), extentContaining(d.lat, d.lon)]);
  if (!rO || !rD || rO.id !== rD.id) {
    const which = !rO && !rD ? 'Origem e destino estão' : !rO ? 'A origem está' : !rD ? 'O destino está' : 'Origem e destino estão em regiões diferentes e';
    throw ApiError.outOfCoverage(`${which} fora da área atendida pelo MetriCK${rO || rD ? ` (${(rO ?? rD)!.name} e entorno atendido pelas linhas metropolitanas)` : ''}.`);
  }
  const when = parseWhen(q.departureAt);
  const modes = new Set<string>();
  for (const m of q.modes?.length ? q.modes : ALL_MODES) {
    if (!(ALL_MODES as readonly string[]).includes(m)) throw ApiError.validation('Modalidade desconhecida: ' + m);
    modes.add(m);
  }
  const [om, bo, bd] = await Promise.all([municipalityAt(o.lat, o.lon), boundaryContaining(o.lat, o.lon), boundaryContaining(d.lat, d.lon)]);
  const ctx: Ctx = { q, region: rO, when, originMun: om?.code ?? null, pilotMun: rO.municipalityCode, passengers: q.passengers ?? 1, modes, fullCoverage: !!bo && !!bd };
  const c = new Collector();
  const enabled = enabledModes(rO);
  for (const m of [...modes]) if (!enabled.has(m)) { c.unavailable(m, 'Modalidade não habilitada para esta região.'); modes.delete(m); }
  inc('journeys_compare');

  const safe = async (mode: string | string[], fn: () => Promise<void> | void) => {
    try { await fn(); } catch (e: any) {
      const list = Array.isArray(mode) ? mode : [mode];
      const msg = e instanceof OrsUnavailable ? e.message : 'Falha ao calcular esta modalidade.';
      if (!(e instanceof OrsUnavailable)) console.error('Falha ao calcular', list.join(','), e);
      for (const m of list) if (modes.has(m) && !c.status.has(m)) c.unavailable(m, msg);
    }
  };
  let tr: PlanResult | null = null;
  const tasks: Promise<void>[] = [];
  if (modes.has('WALK')) tasks.push(safe('WALK', () => walk(ctx, c, false)));
  if (modes.has('WHEELCHAIR')) tasks.push(safe('WHEELCHAIR', () => wheelchair(ctx, c)));
  if (ROAD.some((m) => modes.has(m))) tasks.push(safe(ROAD, () => road(ctx, c)));
  if (modes.has('BIKE') || modes.has('BIKE_SHARE')) tasks.push(safe(['BIKE', 'BIKE_SHARE'], () => bike(ctx, c)));
  if (modes.has('TRANSIT') || modes.has('RIDE_HAIL_TRANSIT'))
    tasks.push(safe('TRANSIT', async () => {
      tr = planTransit(o.lat, o.lon, d.lat, d.lon, when, q.wheelchair === true);
      if (modes.has('TRANSIT')) await addTransit(ctx, c, tr);
    }));
  await Promise.all(tasks);
  if (modes.has('RIDE_HAIL_TRANSIT')) await safe('RIDE_HAIL_TRANSIT', () => rideHailTransit(ctx, c, tr));

  const statuses = ALL_MODES.filter((m) => c.status.has(m)).map((m) => c.status.get(m)!);
  const sorting = sortAlternatives(c.alts, rO);
  const routeIds = new Set<string>();
  for (const a of c.alts) for (const l of a.orderedLegs) if (l.route) routeIds.add(String(l.route.id));
  const notices = await noticesForRoutes([...routeIds], rO.id).catch(() => []);
  const warnings = [...new Set(c.warnings)];
  const h = holidayName(when.slice(0, 10));
  if (h) warnings.push(`Data com feriado (${h}): o GTFS não informa feriados e a operação pode seguir outra tabela.`);
  if (!c.alts.length) warnings.push('Nenhuma alternativa disponível com os dados e serviços atuais. Veja o motivo de cada modalidade.');
  return { requestId: q.requestId ?? null, regionCode: rO.code, regionName: rO.name, departureAt: when, alternatives: c.alts, modeStatus: statuses, warnings, sorting, notices,
    privacy: 'Origem e destino desta consulta não são armazenados no servidor.' };
}

function coverage(ctx: Ctx) {
  return ctx.fullCoverage ? { level: 'FULL', description: `Origem e destino em ${ctx.region.name}.` }
    : { level: 'EXTENDED', description: `Trajeto na área de roteamento ampliada de ${ctx.region.name} (municípios vizinhos atendidos pelas linhas metropolitanas).` };
}

function alt(ctx: Ctx, a: { id: string; title: string; modes: string[]; legs: JourneyLeg[]; dist: number; dur: number; wait: number | null; walk: number; transfers: number;
  dep: string; cost: CostResult; provider: string; warnings: string[]; dataVersion: string; extras?: Record<string, unknown> }): JourneyAlternative {
  const ex: Record<string, unknown> = { ...(a.extras ?? {}) };
  if (a.cost.emissionsNote) ex.emissionsNote = a.cost.emissionsNote;
  if (a.cost.cost.total != null && a.cost.cost.perUnit === 'VEHICLE' && ctx.passengers > 1) ex.perPersonIfShared = Math.round((a.cost.cost.total * 100) / ctx.passengers) / 100;
  return { id: a.id, title: a.title, modes: a.modes, orderedLegs: a.legs, distanceMeters: a.dist, durationSeconds: a.dur, waitSeconds: a.wait, walkingDistanceMeters: a.walk,
    transfers: a.transfers, departure: a.dep, arrival: addSeconds(a.dep, a.dur), cost: a.cost.cost, coverage: coverage(ctx), routingProvider: a.provider, warnings: a.warnings,
    routeDataVersion: a.dataVersion, emissionsKgCo2: a.cost.emissionsKgCo2 == null ? null : Math.round(a.cost.emissionsKgCo2 * 100) / 100, extras: ex };
}

function leg(ctx: Ctx, mode: string, dist: number, dur: number, geometry: number[][], source: string, cost: number | null, notes: string[] = []): JourneyLeg {
  const { origin: o, destination: d } = ctx.q;
  return { sequence: 0, mode, from: [o.lon, o.lat], to: [d.lon, d.lat], fromName: label(o, 'Origem'), toName: label(d, 'Destino'), distanceMeters: dist, durationSeconds: dur,
    departure: ctx.when, arrival: addSeconds(ctx.when, dur), route: null, stopIds: null, waitSeconds: null, estimatedCost: cost, geometry, source, status: 'OK', notes };
}

// ------------------------------------------------------------------ caminhada (rede própria OSM)
function walk(ctx: Ctx, c: Collector, accessible: boolean) {
  const mode = accessible ? 'WHEELCHAIR' : 'WALK';
  const g = runtime().walk;
  if (!g) return c.unavailable(mode, 'Rede de caminhada indisponível.');
  const { origin: o, destination: d } = ctx.q;
  const on = g.nearestNode(o.lat, o.lon, 400), dn = g.nearestNode(d.lat, d.lon, 400);
  if (on < 0 || dn < 0) return c.unavailable(mode, 'Origem ou destino a mais de 400 m da rede de caminhada mapeada.');
  const so = haversine(o.lat, o.lon, g.lat(on), g.lon(on)), sd = haversine(d.lat, d.lon, g.lat(dn), g.lon(dn));
  const t = g.shortestPaths([on], [so], 20_000, accessible);
  if (!Number.isFinite(t.dist[dn])) return c.unavailable(mode, accessible ? 'Sem caminho sem escadas na rede mapeada.' : 'Sem caminho a pé na rede mapeada (até 20 km).');
  const meters = Math.round(t.dist[dn] + sd), seconds = Math.round(meters / config.transit.walkSpeedMps);
  const geom = [[round6(o.lon), round6(o.lat)], ...g.pathTo(t, dn), [round6(d.lon), round6(d.lat)]];
  const warnings: string[] = [], notes: string[] = [];
  if (!accessible && g.stepsOnPath(t, dn) > 0) notes.push('O caminho inclui escadas mapeadas.');
  if (accessible) {
    warnings.push('Rota acessível aproximada: evita escadas mapeadas no OpenStreetMap; rampas, guias rebaixadas, largura e inclinação das calçadas podem não estar mapeadas.');
    warnings.push('Tempo estimado pela velocidade de referência de caminhada (4,8 km/h); o tempo real pode variar.');
  }
  if (meters > 5000) warnings.push(`Caminhada longa (${fmtKm(meters)} km).`);
  c.alts.push(alt(ctx, { id: mode.toLowerCase(), title: accessible ? 'Rota acessível (cadeira de rodas)' : 'A pé', modes: [mode],
    legs: [leg(ctx, mode, meters, seconds, geom, 'OpenStreetMap (rede pedonal MetriCK)', 0, notes)], dist: meters, dur: seconds, wait: 0, walk: meters, transfers: 0,
    dep: ctx.when, cost: walkCost(), provider: 'MetriCK (OpenStreetMap)', warnings, dataVersion: 'OSM ' + (runtime().walkChecksum ?? '').slice(0, 8) }));
  c.ok(mode);
}

async function wheelchair(ctx: Ctx, c: Collector) {
  if (orsConfigured()) {
    try {
      const { origin: o, destination: d } = ctx.q;
      const r = await directions('wheelchair', o.lat, o.lon, d.lat, d.lon);
      c.alts.push(alt(ctx, { id: 'wheelchair', title: 'Rota acessível (cadeira de rodas)', modes: ['WHEELCHAIR'],
        legs: [leg(ctx, 'WHEELCHAIR', r.distanceMeters, r.durationSeconds, r.geometry, 'openrouteservice (perfil wheelchair)', 0)], dist: r.distanceMeters,
        dur: r.durationSeconds, wait: 0, walk: r.distanceMeters, transfers: 0, dep: ctx.when, cost: walkCost(), provider: 'openrouteservice',
        warnings: ['Perfil de acessibilidade do openrouteservice; depende do mapeamento de calçadas, guias e inclinações no OpenStreetMap.'],
        dataVersion: 'OpenStreetMap via openrouteservice' }));
      return c.ok('WHEELCHAIR');
    } catch (e) {
      if (e instanceof OrsUnavailable && e.reason === 'NO_ROUTE') return c.unavailable('WHEELCHAIR', 'Nenhuma rota acessível encontrada com os dados mapeados.');
      if (!(e instanceof OrsUnavailable)) throw e;
    }
  }
  walk(ctx, c, true);
}

function trip(ctx: Ctx, r: { distanceMeters: number; durationSeconds: number; hasTollways: boolean | null }): RoadTrip {
  return { distanceMeters: r.distanceMeters, durationSeconds: r.durationSeconds, hasToll: r.hasTollways, originMunicipality: ctx.originMun, fallbackMunicipality: ctx.pilotMun,
    departure: ctx.when, regionId: ctx.region.id };
}

// ------------------------------------------------------------------ viário (carro, moto, elétrico, aplicativo, táxi)
const TITLES: Record<string, string> = { CAR: 'Carro próprio', MOTO: 'Moto própria', EV: 'Carro elétrico', RIDE_HAIL: 'Carro por aplicativo', MOTO_APP: 'Moto por aplicativo', TAXI: 'Táxi' };

async function road(ctx: Ctx, c: Collector) {
  const { origin: o, destination: d } = ctx.q;
  const roadModes = ROAD.filter((m) => ctx.modes.has(m));
  let r: OrsRoute;
  try { r = await directions('driving-car', o.lat, o.lon, d.lat, d.lon); } catch (e) {
    if (e instanceof OrsUnavailable) { roadModes.forEach((m) => c.unavailable(m, e.message)); return; }
    throw e;
  }
  const t = trip(ctx, r);
  if (roadModes.some((mode) => mode === 'RIDE_HAIL' || mode === 'MOTO_APP')) {
    t.destinationMunicipality = (await municipalityAt(d.lat, d.lon))?.code ?? null;
  }
  const p = ctx.passengers;
  for (const m of roadModes) {
    const moto = m === 'MOTO' || m === 'MOTO_APP';
    if (moto && p > (m === 'MOTO' ? 2 : 1)) { c.unavailable(m, `Capacidade da motocicleta insuficiente para ${p} pessoas.`); continue; }
    if (!moto && p > 4) { c.unavailable(m, 'Mais de 4 passageiros: um único carro comum não comporta o grupo.'); continue; }
    const cost = m === 'CAR' || m === 'MOTO' || m === 'EV' ? await vehicleCost(m, t, ctx.q) : m === 'RIDE_HAIL' ? await rideHailCost('CAR_STANDARD', t, ctx.q)
      : m === 'MOTO_APP' ? await rideHailCost('MOTO', t, { ...ctx.q, rideHail: undefined }) : await taxiCost(t);
    const legMode = moto ? 'MOTORCYCLE' : m === 'RIDE_HAIL' ? 'RIDE_HAIL' : m === 'TAXI' ? 'TAXI' : 'CAR';
    const notes: string[] = [];
    if (r.hasTollways) notes.push(`Rota com trecho pedagiado (${fmtKm(r.tollwayMeters)} km).`);
    if (moto) notes.push('Traçado aproximado pelo perfil de automóvel.');
    if (cost.cost.status === 'UNAVAILABLE' && (m === 'TAXI' || m === 'RIDE_HAIL' || m === 'MOTO_APP')) c.noPrice(m, cost.cost.warnings[0] ?? 'Sem preço disponível.');
    else c.ok(m);
    c.alts.push(alt(ctx, { id: m.toLowerCase(), title: TITLES[m], modes: [m], legs: [leg(ctx, legMode, r.distanceMeters, r.durationSeconds, r.geometry, 'openrouteservice', cost.cost.total, notes)],
      dist: r.distanceMeters, dur: r.durationSeconds, wait: 0, walk: 0, transfers: 0, dep: ctx.when, cost, provider: 'openrouteservice',
      warnings: ['Duração sem trânsito em tempo real (estimativa do provedor de rotas pela velocidade das vias); congestionamentos não são considerados.'],
      dataVersion: 'OpenStreetMap via openrouteservice' }));
  }
}

async function bike(ctx: Ctx, c: Collector) {
  const { origin: o, destination: d } = ctx.q;
  let r: OrsRoute;
  try { r = await directions('cycling-regular', o.lat, o.lon, d.lat, d.lon); } catch (e) {
    if (e instanceof OrsUnavailable) { ['BIKE', 'BIKE_SHARE'].filter((m) => ctx.modes.has(m)).forEach((m) => c.unavailable(m, e.message)); return; }
    throw e;
  }
  for (const m of ['BIKE', 'BIKE_SHARE']) {
    if (!ctx.modes.has(m)) continue;
    const cost = m === 'BIKE' ? bikeOwnCost(ctx.q, r.distanceMeters) : await bikeShareCost(trip(ctx, { ...r, hasTollways: false }));
    if (m === 'BIKE_SHARE' && cost.cost.status === 'UNAVAILABLE') { c.noPrice(m, cost.cost.warnings[0]); continue; }
    c.alts.push(alt(ctx, { id: m.toLowerCase(), title: m === 'BIKE' ? 'Bicicleta própria' : 'Bicicleta compartilhada', modes: [m],
      legs: [leg(ctx, 'BICYCLE', r.distanceMeters, r.durationSeconds, r.geometry, 'openrouteservice', cost.cost.total)], dist: r.distanceMeters, dur: r.durationSeconds,
      wait: 0, walk: 0, transfers: 0, dep: ctx.when, cost, provider: 'openrouteservice',
      warnings: ['Perfil ciclístico do openrouteservice; prefere vias adequadas, mas verifique a segurança do trajeto.'], dataVersion: 'OpenStreetMap via openrouteservice' }));
    c.ok(m);
  }
}

// ------------------------------------------------------------------ coletivo
function withLegCosts(legs: JourneyLeg[], cost: CostBreakdown) {
  const byLeg = new Map<number, number>();
  for (const it of cost.items) if (it.legSequence != null && it.amount != null) byLeg.set(it.legSequence, (byLeg.get(it.legSequence) ?? 0) + toCents(it.amount));
  return legs.map((l) => ({ ...l, estimatedCost: l.mode === 'WALK' ? 0 : byLeg.has(l.sequence) ? byLeg.get(l.sequence)! / 100 : null }));
}
const uniqModes = (legs: JourneyLeg[]) => [...new Set(legs.map((l) => l.mode))];
/** Usa os nomes informados pelo visitante para origem e destino nas etapas. */
const named = (ctx: Ctx, legs: JourneyLeg[]) => legs.map((l) => ({ ...l, fromName: l.fromName === 'Origem' ? label(ctx.q.origin, 'Origem') : l.fromName,
  toName: l.toName === 'Destino' ? label(ctx.q.destination, 'Destino') : l.toName }));

async function addTransit(ctx: Ctx, c: Collector, tr: PlanResult) {
  if (!tr.plans.length) return c.unavailable('TRANSIT', tr.unavailableReason ?? 'Sem alternativa de transporte coletivo.');
  const date = ctx.when.slice(0, 10);
  let i = 0;
  for (const p of tr.plans) {
    const fq = await quoteFares(p.rides, ctx.q.paymentCondition, date);
    const cost = transitCost(fq, ctx.passengers);
    const legs = withLegCosts(named(ctx, p.legs), cost.cost);
    const integ: Record<string, unknown>[] = [];
    for (const r of p.rides) for (const x of await integrationsFor(r.routeId, date)) integ.push({ ...x, route: r.routeLabel });
    c.alts.push(alt(ctx, { id: 'transit-' + i++, title: 'Transporte coletivo: ' + p.rides.map((r) => r.routeLabel).join(' + '), modes: uniqModes(legs), legs,
      dist: p.distanceMeters, dur: diffSeconds(p.departure, p.arrival), wait: p.waitSeconds, walk: p.walkMeters, transfers: p.transfers, dep: p.departure, cost,
      provider: 'MetriCK RAPTOR (GTFS + OpenStreetMap)', warnings: [...p.warnings, 'Horários programados do GTFS oficial (sem posição em tempo real).'], dataVersion: p.dataVersion,
      extras: integ.length ? { officialIntegrations: integ } : {} }));
  }
  c.ok('TRANSIT');
}

/** Aplicativo até um ponto com muitas linhas + coletivo; só aparece se chegar ao menos 10 min antes da melhor opção só de coletivo. */
async function rideHailTransit(ctx: Ctx, c: Collector, pure: PlanResult | null) {
  const net = runtime().net;
  if (!net) return c.unavailable('RIDE_HAIL_TRANSIT', 'Sem rede de transporte coletivo ativa.');
  if (!orsConfigured()) return c.unavailable('RIDE_HAIL_TRANSIT', 'Serviço de rotas viárias não configurado (chave do openrouteservice ausente).');
  if (ctx.passengers > 4) return c.unavailable('RIDE_HAIL_TRANSIT', 'Mais de 4 passageiros: um único carro comum não comporta o grupo.');
  const { origin: o, destination: d } = ctx.q;
  const od = haversine(o.lat, o.lon, d.lat, d.lon);
  const s = net.f.stops;
  let cand: number[][] = [];
  for (let i = 0; i < net.stopCount; i++) {
    const lines = net.stopPatterns[i].length / 2;
    if (lines < 6) continue;
    const dist = haversine(o.lat, o.lon, s.lat[i], s.lon[i]);
    if (dist < 1500 || dist > 8000 || haversine(s.lat[i], s.lon[i], d.lat, d.lon) > od) continue;
    cand.push([i, lines]);
  }
  if (!cand.length) return c.unavailable('RIDE_HAIL_TRANSIT', 'Não há pontos de conexão relevantes entre a origem e o destino.');
  cand = cand.sort((a, b) => b[1] - a[1]).slice(0, 12);
  const [dur, dist] = await matrixFrom('driving-car', o.lat, o.lon, cand.map(([i]) => [s.lat[i], s.lon[i]]));
  const pickup = 300;
  const ext: ExternalAccess[] = [];
  cand.forEach(([i], k) => {
    if (dur[k] == null || dur[k] < 0) return;
    ext.push({ stop: i, seconds: Math.round(dur[k] + pickup), meters: Math.round(dist[k]), mode: 'RIDE_HAIL', geometry: [[o.lon, o.lat], [s.lon[i], s.lat[i]]] });
  });
  const r = planTransit(o.lat, o.lon, d.lat, d.lon, ctx.when, ctx.q.wheelchair === true, ext);
  const bestPure = pure?.plans.length ? pure.plans.map((p) => p.arrival).sort()[0] : null;
  const date = ctx.when.slice(0, 10);
  let added = 0;
  for (const p of r.plans) {
    const first = p.legs[0];
    if (first.mode !== 'RIDE_HAIL') continue;
    if (bestPure && diffSeconds(p.arrival, bestPure) < 600) continue;
    const roadRoute = await directions('driving-car', o.lat, o.lon, first.to[1], first.to[0]);
    const rh = await rideHailCost('CAR_STANDARD', trip(ctx, roadRoute), { ...ctx.q, rideHail: undefined });
    const tc = transitCost(await quoteFares(p.rides, ctx.q.paymentCondition, date), ctx.passengers);
    const b = new Breakdown().method('COMBINED');
    for (const it of rh.cost.items) b.add({ component: it.component, leg: 0, cents: it.amount == null ? null : toCents(it.amount), low: it.amountLow == null ? null : toCents(it.amountLow),
      high: it.amountHigh == null ? null : toCents(it.amountHigh), status: String(it.status), source: it.source, label: it.label, params: it.parameters, validAt: it.validAt, unit: 'por veículo' });
    if (rh.cost.status === 'UNAVAILABLE') b.missing('Etapa de carro por aplicativo (sem cotação ou estimativa disponível)');
    for (const it of tc.cost.items) b.add({ component: it.component, leg: it.legSequence, cents: it.amount == null ? null : toCents(it.amount), status: String(it.status),
      source: it.source, label: it.label, params: it.parameters, validAt: it.validAt, unit: it.unit });
    tc.cost.unknownItems.forEach((u) => b.missing(u));
    [...tc.cost.assumptions, ...rh.cost.assumptions].forEach((a) => b.assume(a));
    tc.cost.warnings.forEach((w) => b.warn(w));
    b.assume('Total combinado = soma das etapas cobradas; integrações aplicadas apenas entre etapas de coletivo.');
    b.assume('Inclui margem de 5 minutos para embarque no aplicativo.');
    const cost: CostResult = { cost: b.build(), emissionsKgCo2: null, emissionsNote: null };
    const legs = [{ ...first, fromName: label(o, 'Origem'), distanceMeters: roadRoute.distanceMeters, geometry: roadRoute.geometry, source: 'openrouteservice', estimatedCost: rh.cost.total },
      ...withLegCosts(named(ctx, p.legs.slice(1)), tc.cost)];
    c.alts.push(alt(ctx, { id: 'ride-hail-transit-' + added, title: `Aplicativo até ${first.toName} + coletivo`, modes: uniqModes(legs), legs,
      dist: p.distanceMeters - first.distanceMeters + roadRoute.distanceMeters, dur: diffSeconds(p.departure, p.arrival), wait: p.waitSeconds, walk: p.walkMeters,
      transfers: p.transfers, dep: p.departure, cost, provider: 'openrouteservice + MetriCK RAPTOR',
      warnings: ['Combinação gerada porque chega pelo menos 10 minutos antes da melhor opção só de coletivo.', ...p.warnings], dataVersion: p.dataVersion }));
    if (++added >= 2) break;
  }
  if (!added) c.unavailable('RIDE_HAIL_TRANSIT', 'Nenhuma combinação aplicativo + coletivo é significativamente mais rápida que o coletivo direto.');
  else c.ok('RIDE_HAIL_TRANSIT');
}

// ------------------------------------------------------------------ ordenação
const norm = (v: number, min: number, max: number) => (max - min < 1e-9 ? 0 : (v - min) / (max - min));

export function sortAlternatives(alts: JourneyAlternative[], region: Pick<Region, 'config'>) {
  const w: Record<string, number> = { cost: 0.45, time: 0.4, walking: 0.1, transfers: 0.05 };
  const cw = region.config?.rankingWeights ?? {};
  for (const k of Object.keys(w)) if (typeof cw[k] === 'number' && cw[k] >= 0) w[k] = cw[k];
  const complete = (a: JourneyAlternative) => a.cost.total != null;
  const known = alts.filter(complete);
  const costs = known.map((a) => a.cost.total!);
  const cMin = Math.min(...costs, Infinity), cMax = Math.max(...costs, -Infinity);
  const durs = alts.map((a) => a.durationSeconds);
  const tMin = Math.min(...durs), tMax = Math.max(...durs);
  const wMax = Math.max(0, ...alts.map((a) => a.walkingDistanceMeters)), trMax = Math.max(0, ...alts.map((a) => a.transfers));
  const score: Record<string, number> = {};
  for (const a of known)
    score[a.id] = Math.round((w.cost * norm(a.cost.total!, cMin, cMax) + w.time * norm(a.durationSeconds, tMin, tMax) + w.walking * norm(a.walkingDistanceMeters, 0, wMax)
      + w.transfers * norm(a.transfers, 0, trMax)) * 1000) / 1000;
  const fastest = [...alts].sort((a, b) => a.durationSeconds - b.durationSeconds).map((a) => a.id);
  const unknown = alts.filter((a) => !complete(a)).sort((a, b) => a.durationSeconds - b.durationSeconds).map((a) => a.id);
  const cheapest = [...known].sort((a, b) => a.cost.total! - b.cost.total! || a.durationSeconds - b.durationSeconds).map((a) => a.id).concat(unknown);
  const balanced = [...known].sort((a, b) => score[a.id] - score[b.id]).map((a) => a.id).concat(unknown);
  alts.sort((a, b) => balanced.indexOf(a.id) - balanced.indexOf(b.id));
  const cheapestKnown = known.length ? known.reduce((m, a) => (a.cost.total! < m.cost.total! ? a : m)) : null;
  return { default: 'BALANCED', weights: w, normalization: 'Mínimo-máximo entre as alternativas com custo conhecido; custos indisponíveis ou incompletos ficam ao final.',
    orders: { FASTEST: fastest, CHEAPEST: cheapest, BALANCED: balanced }, scores: score,
    cheapestDependsOnEstimates: !!cheapestKnown && ['ESTIMATED', 'MIXED'].includes(cheapestKnown.cost.status) };
}
