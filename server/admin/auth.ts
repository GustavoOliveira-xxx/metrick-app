import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import { config } from '../core/config.js';
import { one, q } from '../core/db.js';
import { ApiError } from '../core/errors.js';
import { sha256 } from '../core/http.js';
import { audit } from './audit.js';

/**
 * Autenticação do painel: senha com bcrypt, sessão opaca (apenas o hash SHA-256 do token fica no banco), bloqueio temporário
 * após tentativas inválidas e limite por origem compartilhado entre instâncias. O primeiro administrador só nasce de
 * variáveis de ambiente (nunca há credencial padrão no código ou no banco).
 */
const COST = 12;
let dummyHash: string | null = null;
const invalid = () => new ApiError(401, 'INVALID_CREDENTIALS', 'Usuário ou senha inválidos.');

export function passwordProblem(p: string): string | null {
  if (p.length < 12 || !/[A-Za-zÀ-ÿ]/.test(p) || !/\d/.test(p)) return 'A senha deve ter ao menos 12 caracteres, com letras e números.';
  if (p.length > 128) return 'Senha longa demais.';
  return null;
}

export async function ensureInitialAdmin(log = console.log) {
  const n = (await one(`SELECT count(*)::int AS n FROM admin_user`))!.n;
  if (n > 0) return false;
  const { initialUsername: u, initialPassword: p } = config.admin;
  if (!u || !p) { log('Nenhum administrador cadastrado. Defina METRICK_ADMIN_USERNAME e METRICK_ADMIN_INITIAL_PASSWORD para criar o primeiro acesso.'); return false; }
  const problem = passwordProblem(p);
  if (problem) throw new Error('METRICK_ADMIN_INITIAL_PASSWORD inválida: ' + problem);
  const username = u.trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,64}$/.test(username)) throw new Error('METRICK_ADMIN_USERNAME inválido (3 a 64 caracteres: letras, números, ponto, hífen ou sublinhado).');
  await q(`INSERT INTO admin_user(username, display_name, password_hash) VALUES ($1,$2,$3)`, [username, u.trim(), await bcrypt.hash(p, COST)]);
  await audit(null, 'CREATE_INITIAL_ADMIN', 'admin_user', username, {});
  log('Administrador inicial criado a partir das variáveis de ambiente. Troque a senha no primeiro acesso e remova a variável da senha.');
  return true;
}

/** Limite de tentativas por origem (hash do IP), persistido para valer entre instâncias serverless. */
async function throttle(key: string, max: number, windowMinutes: number) {
  const r = await one(`INSERT INTO rate_bucket(key, window_start, count) VALUES ($1, now(), 1)
      ON CONFLICT (key) DO UPDATE SET count = CASE WHEN rate_bucket.window_start < now() - make_interval(mins => $2) THEN 1 ELSE rate_bucket.count + 1 END,
        window_start = CASE WHEN rate_bucket.window_start < now() - make_interval(mins => $2) THEN now() ELSE rate_bucket.window_start END
      RETURNING count`, [key, windowMinutes]);
  if (r!.count > max) throw ApiError.rateLimited('Muitas tentativas de acesso. Aguarde alguns minutos.');
}

export async function login(username: unknown, password: unknown, originKey: string) {
  await throttle('login:' + originKey, 20, 15);
  const u = String(username ?? '').trim().toLowerCase().slice(0, 64), pw = String(password ?? '').slice(0, 200);
  const r = await one(`SELECT id, username, display_name, password_hash, status, failed_attempts, locked_until FROM admin_user WHERE username = $1`, [u]);
  if (!r) { await bcrypt.compare(pw, (dummyHash ??= await bcrypt.hash('metrick-' + randomBytes(8).toString('hex'), COST))); throw invalid(); }
  if (r.locked_until && new Date(r.locked_until) > new Date()) {
    await audit(r.id, 'LOGIN_LOCKED', 'admin_user', r.id, {});
    throw new ApiError(423, 'ACCOUNT_LOCKED', 'Acesso temporariamente bloqueado por tentativas inválidas. Tente mais tarde.');
  }
  if (r.status !== 'ACTIVE' || !(await bcrypt.compare(pw, r.password_hash))) {
    const fails = r.failed_attempts + 1, lock = fails >= config.admin.maxFailedAttempts;
    await q(`UPDATE admin_user SET failed_attempts = $1, locked_until = CASE WHEN $2 THEN now() + make_interval(mins => $3) ELSE NULL END WHERE id = $4`,
      [lock ? 0 : fails, lock, config.admin.lockMinutes, r.id]);
    await audit(r.id, lock ? 'LOGIN_FAILED_LOCKED' : 'LOGIN_FAILED', 'admin_user', r.id, {});
    throw invalid();
  }
  const token = randomBytes(32).toString('base64url');
  const exp = (await one(`INSERT INTO admin_session(token_hash, admin_id, expires_at) VALUES ($1,$2, now() + make_interval(hours => $3)) RETURNING expires_at`,
    [sha256(token), r.id, config.admin.sessionHours]))!.expires_at;
  await q(`UPDATE admin_user SET failed_attempts = 0, locked_until = NULL, last_login_at = now() WHERE id = $1`, [r.id]);
  await q(`DELETE FROM admin_session WHERE expires_at < now()`);
  await audit(r.id, 'LOGIN', 'admin_user', r.id, {});
  return { token, expiresAt: exp, admin: { id: r.id, username: r.username, displayName: r.display_name } };
}

export async function resolve(token: string | undefined) {
  if (!token || token.length < 20 || token.length > 100) return null;
  const h = sha256(token);
  const r = await one(`SELECT u.id, u.username, u.display_name, s.last_seen_at FROM admin_session s JOIN admin_user u ON u.id = s.admin_id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND u.status = 'ACTIVE'`, [h]);
  if (!r) return null;
  if (Date.now() - new Date(r.last_seen_at).getTime() > 60_000) await q(`UPDATE admin_session SET last_seen_at = now() WHERE token_hash = $1`, [h]);
  return { id: r.id as number, username: r.username as string, displayName: r.display_name as string };
}

export async function logout(token: string | undefined, adminId: number | null) {
  if (!token) return;
  await q(`DELETE FROM admin_session WHERE token_hash = $1`, [sha256(token)]);
  await audit(adminId, 'LOGOUT', 'admin_user', adminId, {});
}

export async function changePassword(adminId: number, current: unknown, next: unknown) {
  const r = await one(`SELECT password_hash FROM admin_user WHERE id = $1`, [adminId]);
  if (!r || !(await bcrypt.compare(String(current ?? ''), r.password_hash))) throw invalid();
  const n = String(next ?? '');
  const problem = passwordProblem(n);
  if (problem) throw ApiError.validation(problem);
  if (await bcrypt.compare(n, r.password_hash)) throw ApiError.validation('A nova senha deve ser diferente da atual.');
  await q(`UPDATE admin_user SET password_hash = $1 WHERE id = $2`, [await bcrypt.hash(n, COST), adminId]);
  await q(`DELETE FROM admin_session WHERE admin_id = $1`, [adminId]);
  await audit(adminId, 'CHANGE_PASSWORD', 'admin_user', adminId, {});
}

export async function createAdmin(username: string, displayName: string, password: string, byAdmin: number | null) {
  const u = username.trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,64}$/.test(u)) throw ApiError.validation('Usuário inválido (3 a 64 caracteres: letras, números, ponto, hífen ou sublinhado).');
  const problem = passwordProblem(password);
  if (problem) throw ApiError.validation(problem);
  const r = await q(`INSERT INTO admin_user(username, display_name, password_hash) VALUES ($1,$2,$3) ON CONFLICT (username) DO NOTHING RETURNING id`,
    [u, displayName.trim().slice(0, 120) || u, await bcrypt.hash(password, COST)]);
  if (!r.length) throw ApiError.conflict('Usuário já existe.');
  await audit(byAdmin, 'CREATE_ADMIN', 'admin_user', r[0].id, { username: u });
  return r[0].id as number;
}
