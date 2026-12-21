/** Dinheiro em centavos inteiros (sem erro de ponto flutuante). A API expõe reais com 2 casas. */
export type Cents = number;
export const toCents = (reais: number | string): Cents => Math.round(Number(reais) * 100);
export const fromCents = (c: Cents | null | undefined): number | null => (c == null ? null : Math.round(c) / 100);
export const roundCents = (v: number): Cents => Math.round(v);
export const brl = (c: Cents) => 'R$ ' + (c / 100).toFixed(2).replace('.', ',');
