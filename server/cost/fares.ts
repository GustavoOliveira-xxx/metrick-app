import { hasDb, q } from '../core/db.js';
import { toCents } from '../core/money.js';
import type { Item } from './breakdown.js';

/**
 * Tarifação do coletivo: sequência de embarques em ordem; tarifa vigente por linha (cadastro manual oficial &gt;
 * importação oficial &gt; GTFS) e integrações oficiais por programação dinâmica, sem dupla contagem.
 */
export interface Ride { legSequence: number; network: string; routeId: string; routeLabel: string; railLine: string | null; boardSecondsOfDay: number;
  gtfsFare: number | null; gtfsSource?: string }
export interface FareQuote { totalCents: number | null; knownCents: number; items: Item[]; unknown: string[]; assumptions: string[]; warnings: string[] }

interface Product { network: string; route: string | null; cents: number; payment: string; origin: string; from: string; to: string | null; sourceUrl: string | null;
  evidence: string | null }
interface Rule { id: number; firstKind: string; firstRef: string | null; secondKind: string; secondRef: string | null; cents: number; payment: string;
  window: number | null; ordered: boolean; priority: number; label: string | null; sourceUrl: string | null; evidence: string | null; origin: string; from: string; to: string | null }

let snap: { products: Product[]; rules: Rule[]; at: number } | null = null;
export function invalidateFares() { snap = null; }
/** Apenas para testes automatizados. */
export function setFareSnapshotForTests(products: Product[], rules: Rule[]) { snap = { products, rules, at: Date.now() + 1e12 }; }
export type { Product as FareProductRow, Rule as TransferRuleRow };

async function load() {
  if (snap && Date.now() - snap.at < 300_000) return snap;
  if (!hasDb()) return (snap = { products: [], rules: [], at: Date.now() });
  const products = (await q(`SELECT network, route_external_id, amount, payment_condition, origin, valid_from, valid_to, source_url, evidence
                               FROM fare_product WHERE status = 'ACTIVE'`)).map((r) => ({
    network: r.network, route: r.route_external_id, cents: toCents(r.amount), payment: r.payment_condition, origin: r.origin, from: r.valid_from, to: r.valid_to,
    sourceUrl: r.source_url, evidence: r.evidence }));
  const rules = (await q(`SELECT id, first_kind, first_ref, second_kind, second_ref, total_amount, payment_condition, window_minutes, ordered, priority, label,
                            source_url, evidence, origin, valid_from, valid_to FROM transfer_rule WHERE status = 'ACTIVE'`)).map((r) => ({
    id: r.id, firstKind: r.first_kind, firstRef: r.first_ref, secondKind: r.second_kind, secondRef: r.second_ref, cents: toCents(r.total_amount), payment: r.payment_condition,
    window: r.window_minutes, ordered: r.ordered, priority: r.priority, label: r.label, sourceUrl: r.source_url, evidence: r.evidence, origin: r.origin, from: r.valid_from, to: r.valid_to }));
  return (snap = { products, rules, at: Date.now() });
}

const valid = (from: string, to: string | null, d: string) => d >= from && (!to || d <= to);
const rank = (o: string) => (o === 'OFFICIAL_MANUAL' ? 3 : o === 'OFFICIAL_IMPORT' ? 2 : 1);
const payOk = (p: string, cond: string) => p === 'ANY' || (cond === 'NO_INTEGRATION' ? p === 'CASH' : p === cond);

export function sourceLabel(origin: string, evidence: string | null, url: string | null) {
  const o = origin === 'OFFICIAL_MANUAL' ? 'Cadastro oficial no painel' : origin === 'OFFICIAL_IMPORT' ? 'EMTU/ARTESP (consulta pública de linhas)' : 'GTFS oficial (fare_attributes)';
  return o + (evidence ? ' · ' + evidence : '') + (url ? ' · ' + url : '');
}

function fareFor(products: Product[], r: Ride, cond: string, date: string, warnings: string[]) {
  const cands = products.filter((p) => valid(p.from, p.to, date) && payOk(p.payment, cond) && (p.route ? p.route === r.routeId : p.network === r.network));
  if (r.gtfsFare != null && r.gtfsFare > 0)
    cands.push({ network: r.network, route: r.routeId, cents: toCents(r.gtfsFare), payment: 'ANY', origin: 'GTFS', from: '0000-01-01', to: null, sourceUrl: null,
      evidence: r.gtfsSource ?? null });
  if (!cands.length) return null;
  cands.sort((a, b) => Number(!!b.route) - Number(!!a.route) || rank(b.origin) - rank(a.origin) || Number(b.payment !== 'ANY') - Number(a.payment !== 'ANY') || b.from.localeCompare(a.from));
  const best = cands[0];
  const gtfs = cands.find((p) => p.origin === 'GTFS');
  if (gtfs && best !== gtfs && gtfs.cents !== best.cents)
    warnings.push(`Linha ${r.routeLabel}: o GTFS informa R$ ${(gtfs.cents / 100).toFixed(2).replace('.', ',')}, mas a tarifa oficial publicada é R$ ${(best.cents / 100).toFixed(2).replace('.', ',')} (valor usado).`);
  return best;
}

function matches(kind: string, ref: string | null, r: Ride) {
  switch (kind) {
    case 'ROUTE': return !!ref && (ref === r.routeId || ref === r.routeLabel);
    case 'ROUTE_SET': return !!ref && ref.split(',').map((s) => s.trim()).includes(r.routeId);
    case 'RAIL_NETWORK': return r.network === 'RAIL';
    case 'RAIL_LINE': return r.network === 'RAIL' && !!ref && ref === r.railLine;
    default: return false;
  }
}

function integration(rules: Rule[], a: Ride, b: Ride, cond: string, date: string): Rule | null {
  if (cond === 'NO_INTEGRATION') return null;
  let best: Rule | null = null;
  for (const x of rules) {
    if (!valid(x.from, x.to, date) || x.payment !== cond) continue;
    const fwd = matches(x.firstKind, x.firstRef, a) && matches(x.secondKind, x.secondRef, b);
    const rev = !x.ordered && matches(x.firstKind, x.firstRef, b) && matches(x.secondKind, x.secondRef, a);
    if (!fwd && !rev) continue;
    if (x.window != null && b.boardSecondsOfDay - a.boardSecondsOfDay > x.window * 60) continue;
    if (!best || x.priority > best.priority || (x.priority === best.priority && x.cents < best.cents)) best = x;
  }
  return best;
}

export async function quoteFares(rides: Ride[], paymentCondition: string | undefined, date: string): Promise<FareQuote> {
  const cond = paymentCondition || 'CARD';
  const { products, rules } = await load();
  const warnings: string[] = [], assumptions: string[] = [];
  const n = rides.length;
  const single = rides.map((r) => fareFor(products, r, cond, date, warnings));
  const pair = rides.map((r, i) => (i + 1 < n ? integration(rules, r, rides[i + 1], cond, date) : null));
  const unk = new Array(n + 1).fill(Infinity), cost = new Array(n + 1).fill(0), choice = new Array(n + 1).fill(0);
  unk[0] = 0;
  const better = (u: number, c: number, u0: number, c0: number) => u0 === Infinity || u < u0 || (u === u0 && c < c0);
  for (let i = 0; i < n; i++) {
    if (unk[i] === Infinity) continue;
    const u1 = unk[i] + (single[i] ? 0 : 1), c1 = cost[i] + (single[i]?.cents ?? 0);
    if (better(u1, c1, unk[i + 1], cost[i + 1])) { unk[i + 1] = u1; cost[i + 1] = c1; choice[i + 1] = 1; }
    if (i + 1 < n && pair[i]) {
      const c2 = cost[i] + pair[i]!.cents;
      if (better(unk[i], c2, unk[i + 2], cost[i + 2])) { unk[i + 2] = unk[i]; cost[i + 2] = c2; choice[i + 2] = 2; }
    }
  }
  const items: Item[] = [], unknown: string[] = [];
  let windowAssumed = false;
  for (let i = n; i > 0;) {
    if (choice[i] === 2) {
      const x = pair[i - 2]!, a = rides[i - 2], b = rides[i - 1];
      if (x.window == null) windowAssumed = true;
      items.unshift({ component: 'TRANSIT_INTEGRATED_FARE', leg: a.legSequence, cents: x.cents, status: 'OFFICIAL', source: sourceLabel(x.origin, x.evidence, x.sourceUrl),
        label: `Integração ${a.routeLabel} + ${b.routeLabel}`, validAt: x.from,
        params: { rides: [a.routeLabel, b.routeLabel], paymentCondition: cond, integration: x.label, ...(x.window != null ? { windowMinutes: x.window } : {}) } });
      i -= 2;
    } else {
      const a = rides[i - 1], p = single[i - 1];
      if (!p) {
        unknown.push('Tarifa da linha ' + a.routeLabel);
        items.unshift({ component: 'TRANSIT_FARE', leg: a.legSequence, cents: null, status: 'UNAVAILABLE', source: null, label: 'Tarifa não confirmada: linha ' + a.routeLabel });
      } else {
        items.unshift({ component: 'TRANSIT_FARE', leg: a.legSequence, cents: p.cents, status: 'OFFICIAL', source: sourceLabel(p.origin, p.evidence, p.sourceUrl),
          label: 'Tarifa da linha ' + a.routeLabel, validAt: p.from === '0000-01-01' ? null : p.from, params: { route: a.routeLabel, paymentCondition: cond, origin: p.origin } });
      }
      i -= 1;
    }
  }
  if (cond !== 'NO_INTEGRATION' && rides.some((ride, i) => i > 0 &&
      ['SPTRANS', 'RAIL'].includes(ride.network) && ['SPTRANS', 'RAIL'].includes(rides[i - 1].network) && !pair[i - 1])) {
    unknown.push('Condição de integração entre embarques SPTrans/trilhos');
    warnings.push('Os valores unitários são exibidos por embarque. O total com integração depende das condições do bilhete e da estação.');
  }
  if (windowAssumed) assumptions.push('A fonte oficial não publica a janela de tempo da integração; o valor integrado supõe conexão dentro do prazo do bilhete.');
  if (cond === 'CARD') assumptions.push('Pagamento com cartão de transporte que permite integração (condição escolhida na consulta).');
  if (cond === 'VALE_TRANSPORTE') assumptions.push('Pagamento com vale-transporte (valores integrados específicos, quando publicados).');
  if (cond === 'NO_INTEGRATION') assumptions.push('Pagamento sem integração: cada embarque paga a tarifa da linha.');
  return { totalCents: unk[n] === 0 ? cost[n] : null, knownCents: cost[n], items, unknown, assumptions, warnings };
}

/** Integrações oficiais publicadas para uma linha (consulta pública). */
export async function integrationsFor(routeId: string, date: string) {
  const { rules } = await load();
  return rules.filter((x) => valid(x.from, x.to, date)).flatMap((x) => {
    const first = x.firstKind === 'ROUTE' && x.firstRef === routeId;
    const second = (x.secondKind === 'ROUTE' && x.secondRef === routeId) || (x.secondKind === 'ROUTE_SET' && (x.secondRef ?? '').split(',').includes(routeId));
    if (!first && !(second && !x.ordered)) return [];
    const withLabel = first ? x.label || describe(x.secondKind, x.secondRef) : 'Linha ' + x.firstRef;
    return [{ with: withLabel, totalAmount: x.cents / 100, paymentCondition: x.payment, windowMinutes: x.window, source: sourceLabel(x.origin, x.evidence, x.sourceUrl), validFrom: x.from }];
  });
}

function describe(kind: string, ref: string | null) {
  return kind === 'RAIL_NETWORK' ? 'Metrô/CPTM' : kind === 'RAIL_LINE' ? `Linha ${ref} (trilhos)` : kind === 'ROUTE_SET' ? `Linhas ${ref}` : `Linha ${ref}`;
}

export async function officialFaresFor(routeId: string, date: string) {
  const { products } = await load();
  return products.filter((p) => p.route === routeId && valid(p.from, p.to, date))
    .sort((a, b) => rank(b.origin) - rank(a.origin))
    .map((p) => ({ amount: p.cents / 100, paymentCondition: p.payment, origin: p.origin, source: sourceLabel(p.origin, p.evidence, p.sourceUrl), validFrom: p.from }));
}
