import { hasDb, q } from '../core/db.js';

/** Trilha de auditoria administrativa (quem, o quê, quando). Sem senhas, tokens ou dados pessoais de visitantes. */
export async function audit(adminId: number | null, action: string, entity: string, entityId: unknown, details: Record<string, unknown>) {
  if (!hasDb()) return;
  await q(`INSERT INTO admin_audit(admin_id, action, entity, entity_id, details) VALUES ($1,$2,$3,$4,$5)`,
    [adminId, action, entity, entityId == null ? null : String(entityId).slice(0, 64), JSON.stringify(details ?? {})]).catch((e) => console.error('Falha na auditoria', e.message));
}

export async function auditLog(limit = 200) {
  return q(`SELECT a.id, a.action, a.entity, a.entity_id, a.details, a.created_at, u.username FROM admin_audit a LEFT JOIN admin_user u ON u.id = a.admin_id
      ORDER BY a.id DESC LIMIT $1`, [Math.min(1000, limit)]);
}
