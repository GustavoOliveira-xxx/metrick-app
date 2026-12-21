import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';

/** Divide uma linha CSV (RFC 4180, sem quebras de linha dentro de campos). */
export function splitCsv(line: string): string[] {
  if (line.indexOf('"') < 0) return line.split(',');
  const out: string[] = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

/** Itera linhas de um CSV GTFS como objetos campo→valor (vazio → undefined). */
export async function* csvRows(stream: Readable): AsyncGenerator<Record<string, string | undefined>> {
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  let header: string[] | null = null;
  for await (let line of rl) {
    if (header === null) {
      if (line.charCodeAt(0) === 0xfeff) line = line.slice(1);
      header = splitCsv(line).map((h) => h.trim());
      continue;
    }
    if (!line) continue;
    const f = splitCsv(line);
    const row: Record<string, string | undefined> = {};
    for (let i = 0; i < header.length; i++) {
      const v = f[i]?.trim();
      row[header[i]] = v === '' ? undefined : v;
    }
    yield row;
  }
}

/** "HH:MM:SS" (aceita &gt; 24h) em segundos; null se ausente/inválido. */
export function seconds(t?: string): number | null {
  if (!t) return null;
  const p = t.split(':');
  if (p.length !== 3) return null;
  const h = Number(p[0]), m = Number(p[1]), s = Number(p[2]);
  if (![h, m, s].every(Number.isFinite)) return null;
  return h * 3600 + m * 60 + s;
}
