import { describe, expect, it } from 'vitest';
import { quoteFares, setFareSnapshotForTests, type Ride } from '../server/cost/fares.js';

const P = (route: string, cents: number, payment = 'ANY', origin = 'OFFICIAL_IMPORT') =>
  ({ network: 'ARTESP', route, cents, payment, origin, from: '2026-01-01', to: null, sourceUrl: 'https://exemplo.oficial', evidence: 'teste' });
const R = (a: string, kind: string, b: string | null, cents: number, payment = 'CARD', window: number | null = null) =>
  ({ id: 1, firstKind: 'ROUTE', firstRef: a, secondKind: kind, secondRef: b, cents, payment, window, ordered: false, priority: 0, label: null, sourceUrl: null, evidence: null,
    origin: 'OFFICIAL_IMPORT', from: '2026-01-01', to: null });
const ride = (seq: number, route: string, network = 'ARTESP', board = 8 * 3600, gtfsFare: number | null = null): Ride =>
  ({ legSequence: seq, network, routeId: route, routeLabel: route, railLine: null, boardSecondsOfDay: board, gtfsFare });

describe('tarifação do coletivo', () => {
  it('cobra a tarifa oficial de cada embarque sem integração publicada', async () => {
    setFareSnapshotForTests([P('090', 640), P('079', 640)], []);
    const q = await quoteFares([ride(1, '090'), ride(3, '079')], 'CARD', '2026-12-22');
    expect(q.totalCents).toBe(1280);
    expect(q.items).toHaveLength(2);
  });
  it('aplica a integração oficial sem dupla contagem', async () => {
    setFareSnapshotForTests([P('090', 640), P('404', 640)], [R('090', 'ROUTE', '404', 1100)]);
    const q = await quoteFares([ride(1, '090'), ride(3, '404')], 'CARD', '2026-12-22');
    expect(q.totalCents).toBe(1100);
    expect(q.items).toHaveLength(1);
    expect(q.items[0].component).toBe('TRANSIT_INTEGRATED_FARE');
  });
  it('não aplica integração de cartão quando o pagamento é sem integração', async () => {
    setFareSnapshotForTests([P('090', 640), P('404', 640)], [R('090', 'ROUTE', '404', 1100)]);
    const q = await quoteFares([ride(1, '090'), ride(3, '404')], 'NO_INTEGRATION', '2026-12-22');
    expect(q.totalCents).toBe(1280);
  });
  it('usa o valor de vale-transporte quando publicado', async () => {
    setFareSnapshotForTests([P('090', 640)], [R('090', 'RAIL_NETWORK', null, 1030), R('090', 'RAIL_NETWORK', null, 1082, 'VALE_TRANSPORTE')]);
    const rides = [ride(1, '090'), ride(3, 'L4', 'RAIL')];
    expect((await quoteFares(rides, 'CARD', '2026-12-22')).totalCents).toBe(1030);
    expect((await quoteFares(rides, 'VALE_TRANSPORTE', '2026-12-22')).totalCents).toBe(1082);
  });
  it('tarifa desconhecida nunca vira zero: total fica nulo e o item aparece como lacuna', async () => {
    setFareSnapshotForTests([P('090', 640)], []);
    const q = await quoteFares([ride(1, '090'), ride(3, 'XYZ')], 'CARD', '2026-12-22');
    expect(q.totalCents).toBeNull();
    expect(q.knownCents).toBe(640);
    expect(q.unknown).toEqual(['Tarifa da linha XYZ']);
  });
  it('não escolhe integração mais cara que pagar cada embarque', async () => {
    setFareSnapshotForTests([P('090', 640), P('404', 640)], [R('090', 'ROUTE', '404', 1300)]);
    expect((await quoteFares([ride(1, '090'), ride(3, '404')], 'CARD', '2026-12-22')).totalCents).toBe(1280);
  });
  it('respeita a janela de integração quando publicada', async () => {
    setFareSnapshotForTests([P('090', 640), P('404', 640)], [R('090', 'ROUTE', '404', 1100, 'CARD', 30)]);
    const late = await quoteFares([ride(1, '090', 'ARTESP', 8 * 3600), ride(3, '404', 'ARTESP', 9 * 3600)], 'CARD', '2026-12-22');
    expect(late.totalCents).toBe(1280);
  });
  it('prefere a tarifa oficial à do GTFS e avisa a divergência', async () => {
    setFareSnapshotForTests([P('090', 640)], []);
    const q = await quoteFares([ride(1, '090', 'ARTESP', 8 * 3600, 6.0)], 'CARD', '2026-12-22');
    expect(q.totalCents).toBe(640);
    expect(q.warnings[0]).toMatch(/GTFS/);
  });
});
