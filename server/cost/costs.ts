import type { JourneyQuery } from '../core/types.js';
import { Breakdown } from './breakdown.js';
import { fuelPrice, FUEL_PRODUCTS } from './fuel.js';
import { label, num, published } from './params.js';
import { estimate } from '../pricestudy/service.js';
import type { FareQuote } from './fares.js';
import { toCents } from '../core/money.js';

/** Fórmulas de custo por modalidade (seção 4.2 da especificação). Nenhum valor desconhecido vira zero. */
export interface RoadTrip { distanceMeters: number; durationSeconds: number; hasToll: boolean | null; originMunicipality: string | null; destinationMunicipality?: string | null;
  fallbackMunicipality: string | null; departure: string; regionId: number | null }
export interface CostResult { cost: ReturnType<Breakdown['build']>; emissionsKgCo2: number | null; emissionsNote: string | null }

const date = (iso: string) => iso.slice(0, 10);
const res = (b: Breakdown, em: number | null = null, note: string | null = null): CostResult => ({ cost: b.build(), emissionsKgCo2: em, emissionsNote: note });
const dec = (v: number, d = 2) => v.toFixed(d).replace('.', ',');

export function walkCost() {
  const b = new Breakdown().method('WALK');
  b.add({ component: 'NO_DIRECT_COST', leg: null, cents: 0, status: 'CALCULATED', source: 'Regra da modalidade', label: 'Sem desembolso direto' });
  return res(b, 0);
}

function economic(b: Breakdown, q: JourneyQuery, distanceMeters: number) {
  const v = q.vehiclePreferences?.economicCostPerKm;
  if (q.includeEconomicCost && v != null && v >= 0) {
    b.economicCents = Math.round((distanceMeters / 1000) * v * 100);
    b.assume('Custo econômico (desgaste, manutenção, depreciação) informado por você e exibido separadamente do desembolso.');
  }
}

export function bikeOwnCost(q: JourneyQuery, distanceMeters: number) {
  const b = new Breakdown().method('BIKE_OWN');
  b.add({ component: 'NO_DIRECT_COST', leg: null, cents: 0, status: 'CALCULATED', source: 'Regra da modalidade', label: 'Bicicleta própria: sem desembolso direto' });
  b.assume('Manutenção da bicicleta não é somada ao desembolso imediato.');
  economic(b, q, distanceMeters);
  return res(b, 0);
}

export async function bikeShareCost(t: RoadTrip) {
  const b = new Breakdown().method('BIKE_SHARE');
  const p = await published('BIKE_SHARE', t.regionId, date(t.departure));
  if (!p) return res(b.unavailable('Tarifa oficial de bicicleta compartilhada não cadastrada para a região.'));
  const minutes = Math.ceil(t.durationSeconds / 60);
  const v = (num(p, 'unlockFee') ?? 0) + Math.max(0, minutes - (num(p, 'includedMinutes') ?? 0)) * (num(p, 'perMinute') ?? 0);
  b.method(label(p)).add({ component: 'BIKE_SHARE_FEE', leg: null, cents: Math.round(v * 100), status: p.evidenceType === 'OFFICIAL' ? 'OFFICIAL' : 'ESTIMATED',
    source: p.source, label: `Bicicleta compartilhada (${minutes} min)`, params: p.params, validAt: p.validFrom });
  b.assume('Disponibilidade de bicicletas e vagas nas estações não é verificada.');
  return res(b, 0);
}

/** Carro, moto (combustão) ou veículo elétrico. */
export async function vehicleCost(mode: 'CAR' | 'MOTO' | 'EV', t: RoadTrip, q: JourneyQuery): Promise<CostResult> {
  const b = new Breakdown().vehicle();
  const vp = q.vehiclePreferences ?? {};
  const km = t.distanceMeters / 1000;
  let emissions: number | null = null;
  const ef = await published('EMISSION_FACTORS', t.regionId, date(t.departure));
  if (mode === 'EV') {
    b.method('EV_ENERGY');
    const loss = vp.evChargingLoss ?? 0;
    if (vp.evKwhPerKm == null) b.missing('Consumo do veículo elétrico (kWh/km)');
    if (vp.evPricePerKwh == null) b.missing('Preço da energia (R$/kWh)');
    if (vp.evKwhPerKm != null && vp.evPricePerKwh != null) {
      const kwh = (km * vp.evKwhPerKm) / (1 - Math.min(0.5, Math.max(0, loss)));
      b.add({ component: 'ENERGY', leg: null, cents: Math.round(kwh * vp.evPricePerKwh * 100), status: 'CALCULATED', source: 'Consumo e preço informados por você',
        label: `Energia (${dec(kwh, 1)} kWh)`, params: { kwhPerKm: vp.evKwhPerKm, pricePerKwh: vp.evPricePerKwh, chargingLoss: loss } });
      const f = num(ef, 'ELECTRICITY');
      if (f != null) emissions = kwh * f;
    }
  } else {
    const moto = mode === 'MOTO';
    b.method(moto ? 'MOTO_FUEL' : 'CAR_FUEL');
    let fuel = (moto ? vp.motoFuel : vp.carFuel) ?? 'GASOLINA_COMUM';
    if (!FUEL_PRODUCTS[fuel]) fuel = 'GASOLINA_COMUM';
    let kmpl = (moto ? vp.motoKmPerLiter : vp.carKmPerLiter) ?? null;
    let referenceUsed = false;
    let consumptionSource = 'Consumo informado por você';
    if (kmpl == null) {
      const ref = await published(moto ? 'MOTO_FUEL' : 'CAR_FUEL', t.regionId, date(t.departure));
      const r = num(ref, 'referenceKmPerLiter_' + fuel) ?? num(ref, 'referenceKmPerLiter');
      if (ref && r != null) {
        kmpl = r;
        referenceUsed = true;
        consumptionSource = `Consumo de referência publicado (${label(ref)}: ${ref.source})`;
        b.method(label(ref)).assume(`${consumptionSource}. Referência de ${dec(r, 1)} km/L. Você pode informar o consumo do seu veículo.`);
      }
    }
    let price = vp.fuelPricePerLiter ?? null;
    let priceSource = 'Preço informado por você';
    let validAt: string | null = null;
    if (price == null) {
      let fp = await fuelPrice(t.originMunicipality, fuel);
      if (!fp && t.fallbackMunicipality && t.fallbackMunicipality !== t.originMunicipality) {
        fp = await fuelPrice(t.fallbackMunicipality, fuel);
        if (fp) b.warn(`Sem preço ANP para o município de origem; usada a média de ${fp.municipalityName}.`);
      }
      if (fp) {
        price = fp.mean;
        priceSource = `ANP/LPC, média semanal em ${fp.municipalityName} (${fp.stations ?? '?'} postos, ${fp.periodStart} a ${fp.periodEnd})`;
        validAt = fp.periodEnd;
      }
    }
    const unit = fuel === 'GNV' ? 'm³' : 'L';
    if (kmpl == null) b.missing(`Consumo do veículo (km por ${fuel === 'GNV' ? 'm³' : 'litro'})`);
    if (price == null) b.missing('Preço do combustível');
    if (kmpl != null && kmpl > 0 && price != null) {
      const liters = km / kmpl;
      b.add({ component: 'FUEL', leg: null, cents: Math.round(liters * price * 100), status: referenceUsed ? 'ESTIMATED' : 'CALCULATED', source: priceSource, validAt,
        label: `Combustível (${dec(liters)} ${unit})`, params: { distanceKm: Math.round(km * 100) / 100, kmPerUnit: kmpl, pricePerUnit: price, fuel, consumptionSource } });
      const f = num(ef, fuel);
      if (f != null) emissions = liters * f;
    }
    if (moto) b.warn('Rota de motocicleta aproximada pelo perfil de automóvel; restrições específicas de motocicleta não são consideradas.');
  }
  if (q.tollCost != null) {
    b.add({ component: 'TOLL', leg: null, cents: toCents(q.tollCost), status: 'CALCULATED', source: 'Valor informado por você', label: 'Pedágio' }).fee('toll', true);
  } else if (t.hasToll === true) {
    b.missing('Pedágio (a rota usa via pedagiada; valor não cadastrado; informe o valor)').fee('toll', false);
  } else if (t.hasToll === false) {
    b.assume('O provedor de rotas não identificou trechos pedagiados nesta rota.').fee('toll', true);
  } else {
    b.fee('toll', false).warn('Não foi possível verificar pedágios nesta rota.');
  }
  if (q.parkingCost != null) {
    b.add({ component: 'PARKING', leg: null, cents: toCents(q.parkingCost), status: 'CALCULATED', source: 'Valor informado por você', label: 'Estacionamento' }).fee('parking', true);
  } else {
    b.fee('parking', false).assume('Estacionamento não incluído (informe o valor, se houver).');
  }
  economic(b, q, t.distanceMeters);
  const note = emissions == null ? (ef ? 'Emissão não calculada: consumo não informado.' : 'Fatores de emissão não publicados no painel.') : null;
  return res(b, emissions, note);
}

function isFlag2(p: Record<string, unknown>, when: string) {
  const h = Number(when.slice(11, 13));
  const dow = new Date(when.slice(0, 10) + 'T12:00:00Z').getUTCDay();
  const sunday = p.flag2Sundays === true && dow === 0;
  const hours = p.flag2Hours;
  if (typeof hours === 'string' && /^\d{1,2}-\d{1,2}$/.test(hours)) {
    const [a, z] = hours.split('-').map(Number);
    return (a <= z ? h >= a && h < z : h >= a || h < z) || sunday;
  }
  return sunday;
}

export async function taxiCost(t: RoadTrip) {
  const b = new Breakdown().vehicle().method('TAXI_OFFICIAL');
  const p = await published('TAXI_OFFICIAL', t.regionId, date(t.departure));
  if (!p) return res(b.unavailable('Tabela oficial de táxi não cadastrada para a região; sem preço apresentado.'));
  const flag2 = isFlag2(p.params, t.departure);
  const perKm = flag2 ? num(p, 'perKmFlag2') ?? num(p, 'perKm') ?? 0 : num(p, 'perKm') ?? 0;
  const v = (num(p, 'flagFare') ?? 0) + (perKm * t.distanceMeters) / 1000;
  b.method(label(p)).add({ component: 'TAXI_METER', leg: null, cents: Math.round(v * 100), status: p.evidenceType === 'OFFICIAL' ? 'OFFICIAL' : 'ESTIMATED', source: p.source,
    label: `Bandeirada + quilometragem (${flag2 ? 'bandeira 2' : 'bandeira 1'})`, params: p.params, validAt: p.validFrom });
  if (num(p, 'perHourStopped') != null) b.missing('Tempo parado cobrado pelo taxímetro (depende do trânsito)');
  if (t.hasToll === true) b.missing('Pedágio da rota');
  return res(b);
}

/** Carro/moto por aplicativo: cotação informada > modelo publicado > simulação com parâmetros do visitante > indisponível. */
export async function rideHailCost(category: string, t: RoadTrip, q: JourneyQuery) {
  const b = new Breakdown().vehicle();
  const inp = q.rideHail;
  b.assume('Carro por aplicativo: o valor não é cotação da empresa e não implica disponibilidade de motorista.');
  if (inp?.quoteAmount != null && inp.quoteAmount > 0) {
    b.method('RIDE_HAIL_QUOTE').add({ component: 'RIDE_HAIL_QUOTE', leg: null, cents: toCents(inp.quoteAmount), status: 'OBSERVED',
      source: 'Cotação informada por você' + (inp.quoteObservedAt ? ' em ' + inp.quoteObservedAt : ''), label: 'Cotação do aplicativo', validAt: inp.quoteObservedAt ?? null });
    return res(b);
  }
  const e = await estimate(category, t.regionId, t.distanceMeters, t.durationSeconds, Number(t.departure.slice(11, 13)));
  if (e) {
    b.method(`RIDE_HAIL_MODEL v${e.version}`).add({ component: 'RIDE_HAIL_MODEL', leg: null, cents: Math.round(e.center * 100), low: Math.round(e.low * 100),
      high: Math.round(e.high * 100), status: 'ESTIMATED', source: `Estudo independente MetriCK (${e.samples} observações voluntárias moderadas)`,
      label: 'Estimativa independente (faixa P10–P90)', validAt: e.periodTo,
      params: { samples: e.samples, period: `${e.periodFrom} a ${e.periodTo}`, metrics: e.metrics, ...(e.segment ? { hourSegment: e.segment } : {}) } });
    if (t.hasToll === true) b.warn('A rota tem via pedagiada; o pedágio pode ser cobrado à parte.');
    return res(b);
  }
  if (inp?.simPerKm != null) {
    let v = (inp.simBase ?? 0) + (inp.simPerKm * t.distanceMeters) / 1000 + ((inp.simPerMin ?? 0) * t.durationSeconds) / 60;
    if (inp.simMinimum != null) v = Math.max(v, inp.simMinimum);
    b.method('RIDE_HAIL_SIM').add({ component: 'RIDE_HAIL_SIM', leg: null, cents: Math.round(v * 100), status: 'ESTIMATED', source: 'Simulação com parâmetros informados por você',
      label: 'Simulação (sem confiança empírica)', params: { base: inp.simBase ?? 0, perKm: inp.simPerKm, perMin: inp.simPerMin ?? 0, minimum: inp.simMinimum ?? null } });
    return res(b);
  }
  if (t.originMunicipality === '3552809' && t.destinationMunicipality === '3550308' && t.hasToll === false) {
    const ref = await published('RIDE_HAIL_CORRIDOR', t.regionId, date(t.departure));
    const meanPrice = num(ref, category);
    const meanKm = num(ref, 'meanKm');
    const km = t.distanceMeters / 1000;
    // A referência descreve um único corredor. Limitar a extrapolação a 25% da distância média.
    if (ref && meanPrice && meanKm && Math.abs(km / meanKm - 1) <= 0.25) {
      const amount = Math.round(meanPrice * km / meanKm);
      b.method(label(ref)).add({ component: 'RIDE_HAIL_REFERENCE', leg: null, cents: amount * 100,
        status: 'ESTIMATED', source: ref.source, validAt: ref.validFrom,
        label: 'Simulação pela média histórica de Taboão → São Paulo',
        params: { category, meanPrice, meanKm, distanceKm: km } });
      b.assume(`Referência de R$ ${dec(meanPrice)} na categoria e ${meanKm} km de distância média do corredor considerando todas as categorias. Simulação proporcional à distância, arredondada em reais. Demanda e horário podem alterar o preço.`);
      return res(b);
    }
  }
  return res(b.method('RIDE_HAIL_MODEL').unavailable(
    'Sem dados suficientes para estimar: informe uma cotação do aplicativo ou parâmetros de simulação. A estimativa independente depende de observações voluntárias.'));
}

export function transitCost(fq: FareQuote, passengers: number) {
  const b = new Breakdown().method('TRANSIT_FARE');
  for (const i of fq.items) {
    if (passengers <= 1) b.add(i);
    else b.add({ ...i, cents: i.cents == null ? null : i.cents * passengers, unit: `${passengers} pessoas`, label: `${i.label} × ${passengers}` });
  }
  if (passengers > 1) b.assume('Bilhetes individuais: o valor é multiplicado pelo número de pessoas, sem divisão.');
  fq.unknown.forEach((u) => b.missing(u));
  fq.assumptions.forEach((a) => b.assume(a));
  fq.warnings.forEach((w) => b.warn(w));
  return res(b);
}
