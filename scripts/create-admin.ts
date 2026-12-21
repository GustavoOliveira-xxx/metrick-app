/**
 * Cria um administrador adicional (ou recupera o acesso) direto no banco, sem passar pela interface.
 * Uso: DATABASE_URL=... npm run admin:create -- <usuario> "<Nome>"
 * A senha é pedida no terminal (não aparece na tela nem no histórico do shell).
 */
import { createInterface } from 'node:readline';
import { db, hasDb, q } from '../server/core/db.js';
import { createAdmin, passwordProblem } from '../server/admin/auth.js';

function askHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const out = rl as any;
    out._writeToOutput = (s: string) => { if (s.includes(question)) process.stdout.write(s); };
    rl.question(question, (a) => { rl.close(); process.stdout.write('\n'); resolve(a); });
  });
}

async function main() {
  if (!hasDb()) throw new Error('Defina DATABASE_URL.');
  const [username, ...name] = process.argv.slice(2);
  if (!username) throw new Error('Informe o usuário: npm run admin:create -- <usuario> "<Nome>"');
  const password = process.env.METRICK_NEW_ADMIN_PASSWORD || (await askHidden('Senha (mín. 12, letras e números): '));
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  if (!process.env.METRICK_NEW_ADMIN_PASSWORD && (await askHidden('Confirme a senha: ')) !== password) throw new Error('As senhas não conferem.');
  const exists = (await q(`SELECT id FROM admin_user WHERE username = $1`, [username.trim().toLowerCase()]))[0];
  if (exists) throw new Error('Usuário já existe. Para trocar a senha, entre no painel ou desative e crie outro.');
  const id = await createAdmin(username, name.join(' '), password, null);
  console.log(`Administrador criado (id ${id}).`);
}
main().then(() => db().end(), async (e) => { console.error(e.message ?? e); if (hasDb()) await db().end(); process.exit(1); });
