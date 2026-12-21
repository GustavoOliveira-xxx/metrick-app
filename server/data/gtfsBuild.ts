import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { csvRows, seconds } from './csv.js';
import { openZip } from './zip.js';
import { haversine, pointInGeometry, round6 } from '../core/geo.js';
import type { WalkGraph } from '../routing/walkGraph.js';
import type { NetworkFile } from '../routing/network.js';

export interface BuildInput {
  zipPath: string;
  sourceCode: string;        // ex.: ARTESP_GTFS
  network: string;           // rede dos ônibus: ARTESP, SPTRANS, MUNICIPAL...
  sourceUrl: string;
  collectedAt: string;
  extent: [number, number, number, number]; // minLon, minLat, maxLon, maxLat
  pilotBoundary: any;        // GeoJSON geometry
  municipalities: { code: string; name: string; geometry: any }[];
  walk: WalkGraph | null;
  walkChecksum: string | null;
  transferRadiusMeters: number;
  walkSpeedMps: number;
}

export interface BuildResult { file: NetworkFile | null; errors: string[]; warnings: string[]; stats: Record<string, unknown> }

async function sha256File(p: string) {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(p)) h.update(chunk as Buffer);
  return h.digest('hex');
}

/**
 * GTFS → rede compacta. Mantém inteiras as viagens que tocam a extensão de roteamento; agrupa viagens com mesma
 * sequência e mesmos tempos relativos em padrões; não interpola horários ausentes (não inventa dados).
 */
export async function buildNetwork(inp: BuildInput): Promise<BuildResult> {
  const errors: string[] = [], warnings: string[] = [];
  const checksum = await sha256File(inp.zipPath);
  const zip = await openZip(inp.zipPath);
  try {
    for (const req of ['agency.txt', 'routes.txt', 'trips.txt', 'stops.txt', 'stop_times.txt'])
      if (!zip.names.includes(req)) errors.push('Arquivo obrigatório ausente: ' + req);
    if (!zip.names.includes('calendar.txt') && !zip.names.includes('calendar_dates.txt')) errors.push('Feed sem calendar.txt e sem calendar_dates.txt.');
    if (errors.length) return { file: null, errors, warnings, stats: {} };
    const [x0, y0, x1, y1] = inp.extent;

    // 1. pontos
    const stops = new Map<string, { name: string; lat: number; lon: number }>();
    const inExtent = new Set<string>();
    let badCoords = 0;
    for await (const r of csvRows(await zip.open('stops.txt'))) {
      const id = r.stop_id, lat = Number(r.stop_lat), lon = Number(r.stop_lon);
      if (!id || !r.stop_lat || !r.stop_lon) continue;
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) { badCoords++; continue; }
      stops.set(id, { name: r.stop_name ?? id, lat, lon });
      if (lon >= x0 && lon <= x1 && lat >= y0 && lat <= y1) inExtent.add(id);
    }
    if (badCoords) warnings.push(`${badCoords} pontos com coordenadas inválidas ignorados.`);
    if (!inExtent.size) return { file: null, errors: ['Nenhum ponto do feed está dentro da extensão de roteamento da região.'], warnings, stats: {} };

    // 2. viagens (metadados)
    const tripMeta = new Map<string, { route: string; service: string; dir: string; headsign: string; shape: string }>();
    for await (const r of csvRows(await zip.open('trips.txt'))) {
      if (!r.trip_id || !r.route_id || !r.service_id) continue;
      tripMeta.set(r.trip_id, { route: r.route_id, service: r.service_id, dir: r.direction_id ?? '', headsign: r.trip_headsign ?? '', shape: r.shape_id ?? '' });
    }

    const departures = new Map<string, Set<number>>();
    if (zip.names.includes('frequencies.txt')) {
      for await (const row of csvRows(await zip.open('frequencies.txt'))) {
        const start = seconds(row.start_time), end = seconds(row.end_time), step = Number(row.headway_secs);
        if (!row.trip_id || start == null || end == null || end <= start || end > 172800 || !Number.isInteger(step) || step < 1) {
          throw new Error('Janela inválida em frequencies.txt.');
        }
        const times = departures.get(row.trip_id) ?? new Set<number>();
        for (let departure = start; departure < end; departure += step) times.add(departure);
        departures.set(row.trip_id, times);
      }
      warnings.push('As partidas por frequência são estimadas pelo intervalo do GTFS.');
    }

    // 3. stop_times em passagem única (exige agrupamento por trip_id)
    type PKey = string;
    const patternIdx = new Map<PKey, number>();
    const patterns: { route: string; dir: string; headsign: string; shape: string; stops: string[]; arr: number[]; dep: number[] }[] = [];
    const tripsOut: { trip: string; pattern: number; first: number; service: string }[] = [];
    const finished = new Set<string>();
    let cur: string | undefined, rows: { seq: number; stop: string; a?: string; d?: string }[] = [];
    let badTimes = 0, rowsKept = 0;
    const flush = () => {
      if (!cur || !rows.length) return;
      if (finished.has(cur)) throw new Error(`stop_times.txt não está agrupado por trip_id (viagem ${cur}).`);
      finished.add(cur);
      if (!rows.some((x) => inExtent.has(x.stop))) return;
      const meta = tripMeta.get(cur);
      if (!meta || rows.length < 2) return;
      rows.sort((a, b) => a.seq - b.seq);
      const st: string[] = [], arr: number[] = [], dep: number[] = [];
      let first: number | null = null, prev = -1;
      for (const x of rows) {
        if (!stops.has(x.stop)) { badTimes++; return; }
        let a = seconds(x.a), d = seconds(x.d);
        if (a == null && d == null) { badTimes++; return; }
        if (a == null) a = d!;
        if (d == null) d = a;
        if (first == null) first = d;
        if (a < prev || d < a) { badTimes++; return; }
        prev = d;
        st.push(x.stop); arr.push(a - first); dep.push(d - first);
      }
      rowsKept += rows.length;
      const key = [meta.route, meta.dir, meta.headsign, meta.shape, st.join('|'), arr.join(','), dep.join(',')].join('#');
      let idx = patternIdx.get(key);
      if (idx === undefined) {
        idx = patterns.length;
        patternIdx.set(key, idx);
        patterns.push({ route: meta.route, dir: meta.dir, headsign: meta.headsign, shape: meta.shape, stops: st, arr, dep });
      }
      const times = departures.get(cur);
      if (times) {
        for (const departure of times) tripsOut.push({ trip: cur + '@' + departure, pattern: idx, first: departure, service: meta.service });
      } else tripsOut.push({ trip: cur, pattern: idx, first: first!, service: meta.service });
    };
    for await (const r of csvRows(await zip.open('stop_times.txt'))) {
      if (r.trip_id !== cur) { flush(); cur = r.trip_id; rows = []; }
      rows.push({ seq: Number(r.stop_sequence), stop: r.stop_id ?? '', a: r.arrival_time, d: r.departure_time });
    }
    flush();
    if (badTimes) warnings.push(`${badTimes} viagens descartadas por horários ausentes ou decrescentes (sem interpolação própria).`);
    if (!tripsOut.length) return { file: null, errors: ['Nenhuma viagem válida na extensão.'], warnings, stats: {} };

    // 4. shapes usados
    const shapeIds = new Set(patterns.map((p) => p.shape).filter(Boolean));
    const shapePts = new Map<string, [number, number, number][]>();
    if (zip.names.includes('shapes.txt') && shapeIds.size) {
      for await (const r of csvRows(await zip.open('shapes.txt'))) {
        if (!r.shape_id || !shapeIds.has(r.shape_id)) continue;
        let a = shapePts.get(r.shape_id);
        if (!a) shapePts.set(r.shape_id, (a = []));
        a.push([Number(r.shape_pt_sequence), Number(r.shape_pt_lon), Number(r.shape_pt_lat)]);
      }
    } else warnings.push('Feed sem shapes: a geometria dos trajetos será a sequência de pontos.');

    // 5. calendário
    const usedServices = new Set(tripsOut.map((t) => t.service));
    const services = new Map<string, { id: string; days: string; start: string; end: string; added: string[]; removed: string[] }>();
    const iso = (d: string) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
    let calStart: string | null = null, calEnd: string | null = null;
    if (zip.names.includes('calendar.txt')) {
      for await (const r of csvRows(await zip.open('calendar.txt'))) {
        if (!r.service_id || !usedServices.has(r.service_id)) continue;
        const days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map((k) => (r[k] === '1' ? '1' : '0')).join('');
        const s = iso(r.start_date!), e = iso(r.end_date!);
        services.set(r.service_id, { id: r.service_id, days, start: s, end: e, added: [], removed: [] });
        if (!calStart || s < calStart) calStart = s;
        if (!calEnd || e > calEnd) calEnd = e;
      }
    }
    let hasCalendarDates = false;
    if (zip.names.includes('calendar_dates.txt')) {
      hasCalendarDates = true;
      for await (const r of csvRows(await zip.open('calendar_dates.txt'))) {
        if (!r.service_id || !usedServices.has(r.service_id) || !r.date) continue;
        let s = services.get(r.service_id);
        if (!s) services.set(r.service_id, (s = { id: r.service_id, days: '0000000', start: '', end: '', added: [], removed: [] }));
        (r.exception_type === '1' ? s.added : s.removed).push(iso(r.date));
        const d = iso(r.date);
        if (r.exception_type === '1') { if (!calStart || d < calStart) calStart = d; if (!calEnd || d > calEnd) calEnd = d; }
      }
    } else warnings.push('Calendário sem calendar_dates.txt: feriados e exceções não são considerados.');
    for (const s of usedServices) if (!services.has(s)) warnings.push(`Serviço ${s} sem calendário: viagens nunca ativas.`);

    // 6. agências, linhas e tarifas
    const usedRoutes = new Set(patterns.map((p) => p.route));
    const agencies: NetworkFile['agencies'] = [];
    for await (const r of csvRows(await zip.open('agency.txt')))
      agencies.push({ id: r.agency_id ?? '_', name: r.agency_name ?? '', url: r.agency_url ?? null, phone: r.agency_phone ?? null });
    const routesRaw: Record<string, string | undefined>[] = [];
    for await (const r of csvRows(await zip.open('routes.txt'))) if (r.route_id && usedRoutes.has(r.route_id)) routesRaw.push(r);
    const fareById = new Map<string, { price: number; currency: string }>();
    if (zip.names.includes('fare_attributes.txt'))
      for await (const r of csvRows(await zip.open('fare_attributes.txt'))) if (r.fare_id && r.price) fareById.set(r.fare_id, { price: Number(r.price), currency: r.currency_type ?? 'BRL' });
    const routeFare = new Map<string, string>();
    let zonal = 0;
    if (zip.names.includes('fare_rules.txt'))
      for await (const r of csvRows(await zip.open('fare_rules.txt'))) {
        if (r.origin_id || r.destination_id || r.contains_id) { zonal++; continue; }
        // A SPTrans associa também produtos de integração à linha. Aqui entra só a tarifa unitária.
        if (inp.sourceCode === 'SPTRANS_GTFS' && r.fare_id?.includes('+')) continue;
        if (r.route_id && r.fare_id) routeFare.set(r.route_id, r.fare_id);
      }
    if (zonal) warnings.push(`${zonal} regras tarifárias zonais não suportadas foram ignoradas.`);

    // 7. índices compactos
    const stopIds = [...new Set(patterns.flatMap((p) => p.stops))];
    const stopIndex = new Map(stopIds.map((s, i) => [s, i]));
    const routeIds = routesRaw.map((r) => r.route_id!);
    const routeIndex = new Map(routeIds.map((r, i) => [r, i]));
    const shapeList = [...shapePts.keys()];
    const shapeIndex = new Map(shapeList.map((s, i) => [s, i]));
    const serviceList = [...services.values()];
    const serviceIndex = new Map(serviceList.map((s, i) => [s.id, i]));
    const tripsByPattern = patterns.map(() => [] as { first: number; svc: number; id: string }[]);
    for (const t of tripsOut) tripsByPattern[t.pattern].push({ first: t.first, svc: serviceIndex.get(t.service) ?? -1, id: t.trip });
    tripsByPattern.forEach((l) => l.sort((a, b) => a.first - b.first));

    const stopLat = stopIds.map((s) => round6(stops.get(s)!.lat)), stopLon = stopIds.map((s) => round6(stops.get(s)!.lon));
    const stopMun = stopIds.map((_, i) => inp.municipalities.find((m) => pointInGeometry(stopLon[i], stopLat[i], m.geometry))?.code ?? null);
    const inPilot = stopIds.map((_, i) => pointInGeometry(stopLon[i], stopLat[i], inp.pilotBoundary));
    const routeServesPilot = new Array(routeIds.length).fill(false);
    patterns.forEach((p) => { if (p.stops.some((s) => inPilot[stopIndex.get(s)!])) routeServesPilot[routeIndex.get(p.route)!] = true; });

    // 8. ligação com a rede pedonal e transferências a pé
    const n = stopIds.length;
    const walkNode = new Array<number>(n).fill(-1), snap = new Array<number>(n).fill(0);
    const transfers: number[][] = Array.from({ length: n }, () => []);
    if (inp.walk) {
      const g = inp.walk;
      for (let i = 0; i < n; i++) {
        const nd = g.nearestNode(stopLat[i], stopLon[i], 200);
        if (nd >= 0) { walkNode[i] = nd; snap[i] = Math.round(haversine(stopLat[i], stopLon[i], g.lat(nd), g.lon(nd))); }
      }
      const byNode = new Map<number, number[]>();
      walkNode.forEach((nd, i) => { if (nd >= 0) { let a = byNode.get(nd); if (!a) byNode.set(nd, (a = [])); a.push(i); } });
      for (let i = 0; i < n; i++) {
        if (walkNode[i] < 0) continue;
        const t = g.shortestPaths([walkNode[i]], [snap[i]], inp.transferRadiusMeters, false);
        for (let j = 0; j < n; j++) {
          if (j === i || walkNode[j] < 0) continue;
          const dd = t.dist[walkNode[j]];
          if (!Number.isFinite(dd)) continue;
          const m = Math.round(dd + snap[j]);
          if (m <= inp.transferRadiusMeters) transfers[i].push(j, Math.round(m / inp.walkSpeedMps), m);
        }
      }
      const inside = (i: number) => stopLon[i] >= x0 && stopLon[i] <= x1 && stopLat[i] >= y0 && stopLat[i] <= y1;
      const unsnapped = walkNode.filter((x, i) => x < 0 && inside(i)).length;
      if (unsnapped) warnings.push(`${unsnapped} pontos dentro da área de roteamento a mais de 200 m da rede de caminhada: sem acesso a pé calculado.`);
      const outside = walkNode.filter((_, i) => !inside(i)).length;
      if (outside) warnings.push(`${outside} pontos fora da área de roteamento (trechos das linhas fora da região) servem apenas como passagem.`);
    } else warnings.push('Sem grafo pedonal: acessos e transferências a pé não foram calculados.');

    let routesNoFare = 0;
    const routesOut = routesRaw.map((r, i) => {
      const type = Number(r.route_type ?? 3);
      const f = routeFare.get(r.route_id!);
      const fare = f ? fareById.get(f) : undefined;
      if (!fare || !(fare.price > 0)) routesNoFare++;
      return {
        id: r.route_id!, short: r.route_short_name ?? r.route_id!, long: r.route_long_name ?? '', type,
        network: type === 1 || type === 2 || type === 12 ? 'RAIL' : inp.network, color: r.route_color ?? null, textColor: r.route_text_color ?? null,
        agency: r.agency_id ?? agencies[0]?.id ?? '_', fare: fare && fare.price > 0 ? fare.price : null, fareCurrency: fare?.currency ?? null, servesPilot: routeServesPilot[i],
      };
    });
    if (routesNoFare) warnings.push(`${routesNoFare} linhas sem tarifa válida no feed: o custo dessas linhas ficará incompleto sem tarifa oficial cadastrada.`);
    if (calEnd) {
      const days = (Date.parse(calEnd) - Date.parse(inp.collectedAt.slice(0, 10))) / 86400000;
      if (days < 30) warnings.push(`Vigência do calendário termina em ${calEnd}; verifique se há versão mais recente na fonte.`);
    }
    const stats = {
      routes: routesOut.length, routesServingPilot: routeServesPilot.filter(Boolean).length, patterns: patterns.length, trips: tripsOut.length,
      stopTimesRows: rowsKept, stops: n, shapes: shapeList.length, services: serviceList.length, fareRoutes: routesOut.length - routesNoFare,
      calendarStart: calStart, calendarEnd: calEnd, transfers: transfers.reduce((s, t) => s + t.length / 3, 0),
    };
    const file: NetworkFile = {
      format: 'MKTN', version: 1,
      source: { code: inp.sourceCode, url: inp.sourceUrl, collectedAt: inp.collectedAt, checksum },
      walkChecksum: inp.walkChecksum, generatedAt: new Date().toISOString(), calendarStart: calStart, calendarEnd: calEnd, hasCalendarDates,
      stats, warnings,
      agencies, routes: routesOut,
      stops: { id: stopIds, name: stopIds.map((s) => stops.get(s)!.name), lat: stopLat, lon: stopLon, mun: stopMun, walkNode, snap, transfers },
      patterns: patterns.map((p, i) => ({
        route: routeIndex.get(p.route)!, dir: p.dir, headsign: p.headsign, shape: p.shape ? shapeIndex.get(p.shape) ?? -1 : -1,
        stops: p.stops.map((s) => stopIndex.get(s)!), arr: p.arr, dep: p.dep,
        tripDep: tripsByPattern[i].map((t) => t.first), tripSvc: tripsByPattern[i].map((t) => t.svc), tripId: tripsByPattern[i].map((t) => t.id),
      })),
      shapes: shapeList.map((s) => shapePts.get(s)!.sort((a, b) => a[0] - b[0]).flatMap((x) => [round6(x[1]), round6(x[2])])),
      services: serviceList,
    };
    return { file, errors, warnings, stats };
  } finally {
    zip.close();
  }
}
