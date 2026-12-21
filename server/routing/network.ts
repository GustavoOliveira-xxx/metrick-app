/** Formato da rede de transporte pré-processada (data/runtime/transit-*.json.gz) e sua forma em memória. */
export interface NetworkFile {
  format: 'MKTN';
  version: 1;
  source: { code: string; url: string; collectedAt: string; checksum: string };
  walkChecksum: string | null;
  generatedAt: string;
  calendarStart: string | null;
  calendarEnd: string | null;
  hasCalendarDates: boolean;
  stats: Record<string, unknown>;
  warnings: string[];
  agencies: { id: string; name: string; url: string | null; phone: string | null }[];
  routes: { id: string; short: string; long: string; type: number; network: string; color: string | null; textColor: string | null; agency: string;
    fare: number | null; fareCurrency: string | null; servesPilot: boolean }[];
  stops: { id: string[]; name: string[]; lat: number[]; lon: number[]; mun: (string | null)[]; walkNode: number[]; snap: number[]; transfers: number[][] };
  patterns: { route: number; dir: string; headsign: string; shape: number; stops: number[]; arr: number[]; dep: number[]; tripDep: number[];
    tripSvc: number[]; tripId: string[] }[];
  shapes: number[][];
  services: { id: string; days: string; start: string; end: string; added: string[]; removed: string[] }[];
}

export class TransitNetwork {
  readonly stopCount: number;
  readonly patternCount: number;
  /** pares (padrão, posição) por ponto */
  readonly stopPatterns: Int32Array[];
  readonly label: string;
  constructor(readonly f: NetworkFile) {
    this.stopCount = f.stops.id.length;
    this.patternCount = f.patterns.length;
    const acc: number[][] = Array.from({ length: this.stopCount }, () => []);
    f.patterns.forEach((p, pi) => p.stops.forEach((s, pos) => acc[s].push(pi, pos)));
    this.stopPatterns = acc.map((a) => Int32Array.from(a));
    this.label = `${f.source.code} ${f.source.collectedAt.slice(0, 10)}`;
  }

  coversDate(d: string): boolean {
    return this.f.services.some((s) => (s.start && d >= s.start && d <= s.end) || s.added.includes(d));
  }

  activeServices(d: string): boolean[] {
    const dow = (new Date(d + 'T12:00:00Z').getUTCDay() + 6) % 7; // segunda = 0
    return this.f.services.map((s) => {
      let on = !!s.start && d >= s.start && d <= s.end && s.days[dow] === '1';
      if (s.added.includes(d)) on = true;
      if (s.removed.includes(d)) on = false;
      return on;
    });
  }
}
