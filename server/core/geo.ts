export const EARTH_R = 6371008.8;

export function haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const p1 = (lat1 * Math.PI) / 180, p2 = (lat2 * Math.PI) / 180;
  const dp = p2 - p1, dl = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

/** Comprimento de uma linha [lon, lat][] em metros. */
export function lengthMeters(c: number[][]): number {
  let s = 0;
  for (let i = 1; i < c.length; i++) s += haversine(c[i - 1][1], c[i - 1][0], c[i][1], c[i][0]);
  return s;
}

/** Ponto em polígono (GeoJSON Polygon/MultiPolygon), ray casting com furos. */
export function pointInGeometry(lon: number, lat: number, g: { type: string; coordinates: any }): boolean {
  const polys: number[][][][] = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  for (const poly of polys) {
    if (!ring(lon, lat, poly[0])) continue;
    let hole = false;
    for (let i = 1; i < poly.length; i++) if (ring(lon, lat, poly[i])) { hole = true; break; }
    if (!hole) return true;
  }
  return false;
}

function ring(x: number, y: number, r: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const xi = r[i][0], yi = r[i][1], xj = r[j][0], yj = r[j][1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
