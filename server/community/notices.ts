import { hasDb, q } from '../core/db.js';
import { ApiError } from '../core/errors.js';

/** Avisos públicos publicados pela administração (interdições, mudanças de itinerário, indisponibilidades). */
const COLS = `n.id, n.title, n.body, n.severity, n.reason, n.route_external_ids, n.starts_at, n.ends_at, n.active, n.updated_at, n.region_id, r.code AS region_code`;
const norm = (r: any) => ({ id: r.id, title: r.title, body: r.body, severity: r.severity, reason: r.reason, routeExternalIds: r.route_external_ids ?? [],
  startsAt: r.starts_at, endsAt: r.ends_at, active: r.active, updatedAt: r.updated_at, regionId: r.region_id, regionCode: r.region_code });

export async function activeNotices(regionCode?: string | null, regionId?: number | null) {
  if (!hasDb()) return [];
  return (await q(`SELECT ${COLS} FROM public_notice n LEFT JOIN region r ON r.id = n.region_id
      WHERE n.active AND n.starts_at <= now() AND (n.ends_at IS NULL OR n.ends_at > now())
        AND (($1::text IS NULL AND $2::bigint IS NULL) OR n.region_id IS NULL OR r.code = $1 OR n.region_id = $2)
      ORDER BY CASE n.severity WHEN 'CRITICAL' THEN 0 WHEN 'WARNING' THEN 1 ELSE 2 END, n.starts_at DESC`, [regionCode ?? null, regionId ?? null])).map(norm);
}

export async function noticesForRoutes(routeIds: string[], regionId: number) {
  return (await activeNotices(null, regionId)).filter((n) => !n.routeExternalIds.length || n.routeExternalIds.some((r: string) => routeIds.includes(r)));
}

export async function allNotices() {
  return (await q(`SELECT ${COLS} FROM public_notice n LEFT JOIN region r ON r.id = n.region_id ORDER BY n.id DESC LIMIT 300`)).map(norm);
}

export async function saveNotice(id: number | null, b: any, adminId: number) {
  const title = String(b.title ?? '').trim(), body = String(b.body ?? '').trim();
  if (!title || !body) throw ApiError.validation('Título e texto são obrigatórios.');
  if (title.length > 200 || body.length > 4000) throw ApiError.validation('Título ou texto longo demais.');
  const severity = b.severity ?? 'INFO';
  if (!['INFO', 'WARNING', 'CRITICAL'].includes(severity)) throw ApiError.validation('Severidade inválida.');
  const startsAt = b.startsAt || null, endsAt = b.endsAt || null;
  if (startsAt && endsAt && Date.parse(endsAt) < Date.parse(startsAt)) throw ApiError.validation('Fim anterior ao início.');
  const routes = [...new Set((Array.isArray(b.routeExternalIds) ? b.routeExternalIds : String(b.routeExternalIds ?? '').split(','))
    .map((s: any) => String(s).trim()).filter(Boolean))].slice(0, 100);
  const args = [b.regionId ?? null, title, body, severity, b.reason ? String(b.reason).slice(0, 64) : null, routes, startsAt, endsAt, b.active !== false];
  if (id == null)
    return (await q(`INSERT INTO public_notice(region_id, title, body, severity, reason, route_external_ids, starts_at, ends_at, active, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7::timestamptz, now()),$8,$9,$10) RETURNING id`, [...args, adminId]))[0].id as number;
  const r = await q(`UPDATE public_notice SET region_id=$1, title=$2, body=$3, severity=$4, reason=$5, route_external_ids=$6, starts_at=COALESCE($7::timestamptz, starts_at),
      ends_at=$8, active=$9, updated_at=now() WHERE id=$10 RETURNING id`, [...args, id]);
  if (!r.length) throw ApiError.notFound('Aviso');
  return id;
}
