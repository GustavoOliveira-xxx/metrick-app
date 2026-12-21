/** Datas/horas locais (America/Sao_Paulo) como texto ISO sem fuso: 'AAAA-MM-DDTHH:MM:SS'. */
export function addSeconds(localIso: string, sec: number): string {
  const t = Date.parse(localIso + 'Z') + sec * 1000;
  return new Date(t).toISOString().slice(0, 19);
}

export function nowLocal(): string {
  const p = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
    .format(new Date());
  return p.replace(' ', 'T') + ':00';
}

export function diffSeconds(a: string, b: string): number {
  return Math.round((Date.parse(b + 'Z') - Date.parse(a + 'Z')) / 1000);
}

export function localHour(localIso: string) {
  return Number(localIso.slice(11, 13));
}

export function dayOfWeek(localIso: string) {
  return new Date(localIso.slice(0, 10) + 'T12:00:00Z').getUTCDay(); // 0 = domingo
}
