import { describe, expect, it } from 'vitest';
import { Breakdown } from '../server/cost/breakdown.js';
import { applyModel, fitModel, huber, segment, type Sample } from '../server/pricestudy/model.js';
import { sortAlternatives } from '../server/journey/service.js';

describe('composição de custo', () => {
  it('soma itens conhecidos e classifica como calculado', () => {
    const b = new Breakdown();
    b.add({ component: 'FUEL', leg: null, cents: 513, status: 'CALCULATED', source: 'ANP', label: 'Combustível' });
    const c = b.build();
    expect(c.total).toBe(5.13);
    expect(c.status).toBe('CALCULATED');
  });
  it('item desconhecido torna o total incompleto, sem zerar', () => {
    const b = new Breakdown();
    b.add({ component: 'FUEL', leg: null, cents: 513, status: 'CALCULATED', source: 'ANP', label: 'Combustível' }).missing('Pedágio');
    const c = b.build();
    expect(c.status).toBe('INCOMPLETE');
    expect(c.total).toBeNull();
    expect(c.subtotalKnown).toBe(5.13);
  });
  it('sem nenhum valor conhecido, fica indisponível', () => {
    const c = new Breakdown().unavailable('Sem tabela oficial').build();
    expect(c.status).toBe('UNAVAILABLE');
    expect(c.total).toBeNull();
  });
  it('mistura de estimado e oficial vira misto, com faixa', () => {
    const b = new Breakdown();
    b.add({ component: 'RIDE', leg: 0, cents: 2000, low: 1700, high: 2500, status: 'ESTIMATED', source: 'modelo', label: 'App' });
    b.add({ component: 'TRANSIT_FARE', leg: 1, cents: 640, status: 'OFFICIAL', source: 'EMTU', label: 'Linha' });
    const c = b.build();
    expect(c.status).toBe('MIXED');
    expect([c.intervalLow, c.total, c.intervalHigh]).toEqual([23.4, 26.4, 31.4]);
  });
});

describe('estudo de preços (regressão robusta)', () => {
  const truth = (km: number, min: number) => 4 + 1.6 * km + 0.3 * min;
  const samples: Sample[] = [];
  let s = 7;
  const rnd = () => ((s = (s * 48271) % 2147483647) / 2147483647);
  for (let i = 0; i < 80; i++) {
    const km = 1 + rnd() * 15, min = km * 2.5 + rnd() * 10, hour = Math.floor(rnd() * 24);
    samples.push({ km, min, hour, amount: truth(km, min) * (0.9 + rnd() * 0.2) });
  }
  samples.push({ km: 5, min: 15, hour: 10, amount: 400 }); // valor aberrante
  it('Huber resiste a valor aberrante', () => {
    const b = huber(samples);
    expect(b[1]).toBeGreaterThan(1.2);
    expect(b[1]).toBeLessThan(2.0);
  });
  it('ajuste gera faixa empírica com P10 < 1 < P90 e métricas fora da amostra', () => {
    const m = fitModel(samples);
    expect(m.params.residualP10).toBeLessThan(1);
    expect(m.params.residualP90).toBeGreaterThan(1);
    expect(m.metrics.cvFolds).toBe(5);
    const e = applyModel(m.params, 8000, 1500, 14);
    expect(e.low).toBeLessThan(e.center);
    expect(e.high).toBeGreaterThan(e.center);
  });
  it('recusa amostra insuficiente', () => { expect(() => fitModel(samples.slice(0, 10))).toThrow(); });
  it('faixas horárias', () => { expect(segment(7)).toBe('PICO_MANHA'); expect(segment(18)).toBe('PICO_TARDE'); expect(segment(23)).toBe('MADRUGADA'); expect(segment(12)).toBe('DEMAIS'); });
});

describe('ordenação', () => {
  const alt = (id: string, total: number | null, dur: number, status = 'OFFICIAL') => ({ id, title: id, modes: [], orderedLegs: [], distanceMeters: 0, durationSeconds: dur,
    waitSeconds: 0, walkingDistanceMeters: 0, transfers: 0, departure: '', arrival: '', coverage: { level: 'FULL', description: '' }, routingProvider: '', warnings: [],
    routeDataVersion: '', emissionsKgCo2: null, extras: {}, cost: { total, status } as any });
  it('custo indisponível nunca aparece como mais barato', () => {
    const alts = [alt('a', null, 600, 'UNAVAILABLE'), alt('b', 6.4, 2000), alt('c', 12.85, 1800)];
    const s = sortAlternatives(alts as any, { config: {} });
    expect(s.orders.CHEAPEST).toEqual(['b', 'c', 'a']);
    expect(s.orders.BALANCED[2]).toBe('a');
    expect(s.orders.FASTEST[0]).toBe('a');
  });
  it('sinaliza quando o mais barato depende de estimativa', () => {
    const s = sortAlternatives([alt('x', 5, 900, 'ESTIMATED'), alt('y', 6.4, 900)] as any, { config: {} });
    expect(s.cheapestDependsOnEstimates).toBe(true);
  });
});
