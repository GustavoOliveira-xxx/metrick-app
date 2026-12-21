const FIXED: Record<string, string> = {
  '01-01': 'Confraternização Universal', '04-21': 'Tiradentes', '05-01': 'Dia do Trabalho', '07-09': 'Revolução Constitucionalista (SP)',
  '09-07': 'Independência', '10-12': 'Nossa Senhora Aparecida', '11-02': 'Finados', '11-15': 'Proclamação da República',
  '11-20': 'Dia Nacional de Zumbi e da Consciência Negra', '12-25': 'Natal',
};

function easter(y: number): Date {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(y, month - 1, day));
}

/** Feriados nacionais e estaduais (SP) relevantes à operação; feriados municipais não são conhecidos. */
export function holidayName(isoDate: string): string | null {
  const f = FIXED[isoDate.slice(5, 10)];
  if (f) return f;
  const y = Number(isoDate.slice(0, 4));
  const t = Date.parse(isoDate.slice(0, 10) + 'T00:00:00Z');
  const e = easter(y).getTime(), day = 86400000;
  if (t === e - 2 * day) return 'Sexta-feira Santa';
  if (t === e - 47 * day || t === e - 48 * day) return 'Carnaval (ponto facultativo)';
  if (t === e + 60 * day) return 'Corpus Christi (ponto facultativo)';
  return null;
}
