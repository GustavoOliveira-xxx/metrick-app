import type { CostBreakdown, CostItem, PriceStatus } from '../core/types.js';

/** Item interno com valores em centavos. */
export interface Item {
  component: string; leg: number | null; cents: number | null; low?: number | null; high?: number | null; status: string; source: string | null; label: string;
  params?: Record<string, unknown>; validAt?: string | null; unit?: string;
}

/** Acumulador de componentes; aplica as regras de natureza do preço (desconhecido nunca vira zero). */
export class Breakdown {
  items: Item[] = [];
  unknown: string[] = [];
  assumptions: string[] = [];
  warnings: string[] = [];
  fees: Record<string, boolean> = {};
  methodVersion: string | null = null;
  perUnit: 'PERSON' | 'VEHICLE' = 'PERSON';
  economicCents: number | null = null;
  private unavailableFlag = false;

  method(m: string) { this.methodVersion = m; return this; }
  vehicle() { this.perUnit = 'VEHICLE'; return this; }
  assume(a?: string | null) { if (a && !this.assumptions.includes(a)) this.assumptions.push(a); return this; }
  warn(w?: string | null) { if (w && !this.warnings.includes(w)) this.warnings.push(w); return this; }
  fee(k: string, included: boolean) { this.fees[k] = included; return this; }
  missing(what: string) { if (!this.unknown.includes(what)) this.unknown.push(what); return this; }
  unavailable(why: string) { this.unavailableFlag = true; return this.warn(why); }
  add(i: Item) { this.items.push(i); return this; }

  build(): CostBreakdown {
    let known = 0, lo = 0, hi = 0, anyRange = false, anyKnown = false;
    const st = new Set<string>();
    for (const i of this.items) {
      if (i.cents == null) continue;
      anyKnown = true;
      known += i.cents; lo += i.low ?? i.cents; hi += i.high ?? i.cents;
      if (i.low != null) anyRange = true;
      st.add(i.status);
    }
    let status: PriceStatus;
    if (this.unavailableFlag && !anyKnown) status = 'UNAVAILABLE';
    else if (this.unknown.length) status = anyKnown ? 'INCOMPLETE' : 'UNAVAILABLE';
    else if (!st.size) status = 'UNAVAILABLE';
    else if (st.size === 1) status = [...st][0] as PriceStatus;
    else if (st.has('ESTIMATED') || st.has('OBSERVED')) status = 'MIXED';
    else if (st.has('CALCULATED')) status = 'CALCULATED';
    else status = [...st][0] as PriceStatus;
    const complete = status !== 'UNAVAILABLE' && status !== 'INCOMPLETE';
    const r = (c: number | null | undefined) => (c == null ? null : Math.round(c) / 100);
    const unit = this.perUnit === 'VEHICLE' ? 'por veículo' : 'por pessoa';
    const items: CostItem[] = this.items.map((i) => ({ component: i.component, legSequence: i.leg, amount: r(i.cents), amountLow: r(i.low), amountHigh: r(i.high),
      currency: 'BRL', unit: i.unit ?? unit, source: i.source, parameters: i.params ?? {}, validAt: i.validAt ?? null, applicable: true, status: i.status, label: i.label }));
    return { currency: 'BRL', status, total: complete ? r(known) : null, subtotalKnown: status === 'UNAVAILABLE' ? null : r(known),
      intervalLow: complete && anyRange ? r(lo) : null, intervalHigh: complete && anyRange ? r(hi) : null, items, unknownItems: [...this.unknown],
      feesIncluded: { ...this.fees }, methodVersion: this.methodVersion, assumptions: [...this.assumptions], warnings: [...this.warnings], perUnit: this.perUnit,
      economicCost: r(this.economicCents) };
  }
}
