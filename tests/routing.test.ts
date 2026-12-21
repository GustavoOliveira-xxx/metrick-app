import { describe, expect, it } from 'vitest';
import { runtime } from '../server/routing/runtime.js';
import { planTransit } from '../server/routing/transitPlanner.js';

/** Teste com os dados reais publicados (ARTESP GTFS + OSM): Centro de Taboão da Serra → Metrô Vila Sônia. */
describe('roteamento com dados reais', () => {
  it('carrega grafo de caminhada e rede GTFS', () => {
    const rt = runtime();
    expect(rt.walk).toBeTruthy();
    expect(rt.net).toBeTruthy();
  });
  it('encontra a linha 090 direta e combinações com transferência', () => {
    const r = planTransit(-23.6262, -46.7916, -23.588, -46.7353, '2026-12-22T08:00:00', false);
    expect(r.unavailableReason).toBeNull();
    const direct = r.plans.find((p) => p.rides.length === 1 && p.rides[0].routeId === '090');
    expect(direct).toBeTruthy();
    for (const p of r.plans) {
      expect(p.arrival > p.departure).toBe(true);
      for (const l of p.legs) expect(l.geometry.length).toBeGreaterThan(1);
    }
  });
  it('fora do calendário do GTFS, informa indisponibilidade em vez de inventar', () => {
    const r = planTransit(-23.6262, -46.7916, -23.588, -46.7353, '2099-03-10T08:00:00', false);
    expect(r.plans).toHaveLength(0);
    expect(r.unavailableReason).toMatch(/calendário/);
  });
});
