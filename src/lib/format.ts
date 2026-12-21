const brlFmt = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
export const brl = (v: number | null | undefined) => (v == null ? '—' : brlFmt.format(v));
export const num = (v: number | null | undefined, d = 1) => (v == null ? '—' : v.toLocaleString('pt-BR', { maximumFractionDigits: d, minimumFractionDigits: 0 }));
export function duration(sec: number | null | undefined) {
  if (sec == null) return '—';
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}
export const distance = (m: number | null | undefined) => (m == null ? '—' : m < 1000 ? `${Math.round(m)} m` : `${num(m / 1000, 1)} km`);
export const time = (iso: string | null | undefined) => (iso ? iso.slice(11, 16) : '—');
export const date = (iso: string | null | undefined) => (iso ? new Date(iso.length === 10 ? iso + 'T12:00:00' : iso).toLocaleDateString('pt-BR') : '—');
export const dateTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '—');
export function nowLocalInput() {
  const p = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date());
  return p.replace(' ', 'T');
}

export const STATUS_LABEL: Record<string, string> = {
  OFFICIAL: 'Oficial', CALCULATED: 'Calculado', OBSERVED: 'Observado', ESTIMATED: 'Estimado', MIXED: 'Misto', INCOMPLETE: 'Incompleto', UNAVAILABLE: 'Indisponível',
};
export const STATUS_HELP: Record<string, string> = {
  OFFICIAL: 'Valor de tabela ou tarifa oficial vigente.',
  CALCULATED: 'Calculado por fórmula com dados oficiais ou informados por você.',
  OBSERVED: 'Cotação informada por você.',
  ESTIMATED: 'Estimativa com incerteza; veja a faixa e o método.',
  MIXED: 'Soma de valores de naturezas diferentes (por exemplo, oficial + estimado).',
  INCOMPLETE: 'Falta ao menos um componente; o subtotal não é o total.',
  UNAVAILABLE: 'Sem dados suficientes para apresentar um valor.',
};
export const MODE_LABEL: Record<string, string> = {
  WALK: 'A pé', BIKE: 'Bicicleta', BIKE_SHARE: 'Bicicleta compartilhada', CAR: 'Carro', MOTO: 'Moto', EV: 'Carro elétrico', TRANSIT: 'Ônibus/trilhos',
  RIDE_HAIL: 'Carro por aplicativo', MOTO_APP: 'Moto por aplicativo', TAXI: 'Táxi', WHEELCHAIR: 'Cadeira de rodas', RIDE_HAIL_TRANSIT: 'Aplicativo + coletivo',
  BUS: 'Ônibus', RAIL: 'Trilhos', SUBWAY: 'Metrô', MOTORCYCLE: 'Moto', BICYCLE: 'Bicicleta',
};
export const MODE_COLOR: Record<string, string> = {
  WALK: '#6b7785', WHEELCHAIR: '#6b7785', BUS: '#b3261e', RAIL: '#1d4f8a', SUBWAY: '#1d4f8a', TRAM: '#1d4f8a', CAR: '#3d4651', MOTORCYCLE: '#5a3d8a', RIDE_HAIL: '#c49343',
  TAXI: '#c49343', BICYCLE: '#1c6b3a', FERRY: '#1d4f8a',
};
