import { q, tx } from '../core/db.js';
import { ApiError } from '../core/errors.js';
import { newProtocol } from './protocol.js';
import { submitObservation } from '../pricestudy/service.js';

/**
 * Contribuições anônimas (relato de erro/sugestão) e observações voluntárias de preço. Sem conta, sem dados pessoais,
 * sem coordenadas exatas (apenas zonas aproximadas). Nada é publicado automaticamente: tudo entra como pendente.
 */
const TARGETS = ['ROUTE', 'STOP', 'FARE', 'TIMETABLE', 'MAP', 'INDICATOR', 'COST', 'OTHER'];
const PII = [/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/, /[\w.+-]+@[\w-]+\.[\w.]+/, /\(?\d{2}\)?\s?9?\d{4}-?\d{4}/];

export async function submitContribution(b: any, regionId: number | null) {
  if (b?.consent !== true) throw ApiError.validation('É necessário concordar com os termos de envio.');
  if (b.type === 'PRICE_OBSERVATION') {
    const o = b.observation ?? {};
    const zone = (z: any) => (z == null || z === '' ? null : String(z).replace(/[^\w-]/g, '').slice(0, 20));
    return submitObservation({ kind: o.kind, category: o.category, provider: o.provider ? String(o.provider).slice(0, 64) : null, originZone: zone(o.originZone),
      destinationZone: zone(o.destinationZone), distanceMeters: Number(o.distanceMeters), durationSeconds: Number(o.durationSeconds), observedDate: String(o.observedDate ?? ''),
      hourBand: Number(o.hourBand), weekday: Number(o.weekday), amount: Number(o.amount), tollIncluded: typeof o.tollIncluded === 'boolean' ? o.tollIncluded : null,
      extrasAmount: o.extrasAmount == null || o.extrasAmount === '' ? null : Number(o.extrasAmount) }, regionId);
  }
  if (!['ERROR_REPORT', 'SUGGESTION'].includes(b.type)) throw ApiError.validation('Tipo de contribuição inválido.');
  const message = String(b.message ?? '').trim();
  if (message.length < 10 || message.length > 2000) throw ApiError.validation('A mensagem deve ter entre 10 e 2.000 caracteres.');
  if (PII.some((re) => re.test(message))) throw ApiError.validation('Remova dados pessoais (e-mail, telefone ou documento) da mensagem.');
  const targetType = b.targetType && TARGETS.includes(b.targetType) ? b.targetType : 'OTHER';
  const protocol = newProtocol('CTB');
  await q(`INSERT INTO contribution(protocol, region_id, type, target_type, target_ref, message) VALUES ($1,$2,$3,$4,$5,$6)`,
    [protocol, regionId, b.type, targetType, b.targetRef ? String(b.targetRef).slice(0, 120) : null, message]);
  return { protocol, status: 'PENDING' };
}

export async function contributionStatus(protocol: string) {
  const p = String(protocol).toUpperCase().slice(0, 24);
  const r = (await q(`SELECT protocol, status, created_at FROM contribution WHERE protocol = $1
      UNION ALL SELECT protocol, status, created_at FROM price_observation WHERE protocol = $1`, [p]))[0];
  if (!r) throw ApiError.notFound('Protocolo');
  return { protocol: r.protocol, status: r.status, receivedAt: String(r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at).slice(0, 10) };
}

export async function listContributions(status: string | null) {
  return q(`SELECT c.id, c.protocol, c.type, c.target_type, c.target_ref, c.message, c.status, c.created_at, r.code AS region_code
      FROM contribution c LEFT JOIN region r ON r.id = c.region_id WHERE ($1::text IS NULL OR c.status = $1) ORDER BY c.id DESC LIMIT 300`, [status]);
}

export async function moderate(subject: 'CONTRIBUTION' | 'PRICE_OBSERVATION', id: number, decision: string, reason: string | null, publishedChange: string | null, adminId: number) {
  const allowed = subject === 'CONTRIBUTION' ? ['APPROVED', 'REJECTED', 'NEEDS_CHECK', 'RESOLVED'] : ['APPROVED', 'REJECTED', 'NEEDS_CHECK'];
  if (!allowed.includes(decision)) throw ApiError.validation('Decisão inválida.');
  const table = subject === 'CONTRIBUTION' ? 'contribution' : 'price_observation';
  await tx(async (c) => {
    const r = await c.query(`UPDATE ${table} SET status = $1 WHERE id = $2 RETURNING id`, [decision, id]);
    if (!r.rowCount) throw ApiError.notFound('Registro');
    await c.query(`INSERT INTO moderation_decision(subject_type, subject_id, decision, reason, published_change, admin_id) VALUES ($1,$2,$3,$4,$5,$6)`,
      [subject, id, decision, reason, publishedChange, adminId]);
  });
}

export async function moderationHistory(subject: string, id: number) {
  return q(`SELECT d.decision, d.reason, d.published_change, d.created_at, u.username FROM moderation_decision d LEFT JOIN admin_user u ON u.id = d.admin_id
      WHERE d.subject_type = $1 AND d.subject_id = $2 ORDER BY d.id DESC`, [subject, id]);
}
