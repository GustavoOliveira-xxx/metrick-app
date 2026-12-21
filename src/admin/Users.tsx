import { useState } from 'react';
import { Field } from '../components/ui';
import { adminApi, adminToken } from '../lib/api';
import { fmtTs, Json, Loading, useAction, useAdmin } from './common';

/** Acesso e auditoria: administradores, troca de senha e trilha de ações. */
export function Users({ me }: { me: { id: number; username: string } }) {
  const users = useAdmin<any[]>('/users');
  const audit = useAdmin<any[]>('/audit?limit=300');
  const act = useAction();
  const [nu, setNu] = useState({ username: '', displayName: '', password: '' });
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' });
  return (
    <div>
      <h1>Acesso e auditoria</h1>
      {act.view}
      <div className="grid-2" style={{ alignItems: 'start' }}>
        <section className="card">
          <h2>Administradores</h2>
          <Loading error={users.error} loading={users.loading && !users.data}>
            <table><thead><tr><th>Usuário</th><th>Situação</th><th>Último acesso</th><th></th></tr></thead><tbody>
              {users.data?.map((u) => <tr key={u.id}><td>{u.username}<div className="small muted">{u.display_name}</div></td><td>{u.status}</td><td className="small">{fmtTs(u.last_login_at)}</td>
                <td>{u.id !== me.id && <button className="btn small ghost" onClick={() => act.run(() => adminApi.post(`/users/${u.id}/status`, { status: u.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' }), 'Atualizado.', `${u.status === 'ACTIVE' ? 'Desativar' : 'Reativar'} ${u.username}?`).then((r) => r && users.reload())}>{u.status === 'ACTIVE' ? 'Desativar' : 'Reativar'}</button>}</td></tr>)}
            </tbody></table>
          </Loading>
          <h3>Novo administrador</h3>
          <Field label="Usuário" id="nu"><input id="nu" autoComplete="off" value={nu.username} onChange={(e) => setNu({ ...nu, username: e.target.value })} /></Field>
          <Field label="Nome" id="nd"><input id="nd" value={nu.displayName} onChange={(e) => setNu({ ...nu, displayName: e.target.value })} /></Field>
          <Field label="Senha inicial" id="np" hint="Mínimo de 12 caracteres, com letras e números. Entregue por canal seguro e peça a troca no primeiro acesso."><input id="np" type="password" autoComplete="new-password" value={nu.password} onChange={(e) => setNu({ ...nu, password: e.target.value })} /></Field>
          <button className="btn" disabled={act.busy} onClick={() => act.run(() => adminApi.post('/users', nu), 'Administrador criado.').then((r) => r && (setNu({ username: '', displayName: '', password: '' }), users.reload()))}>Criar</button>
        </section>
        <section className="card">
          <h2>Trocar minha senha</h2>
          <Field label="Senha atual" id="pc"><input id="pc" type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></Field>
          <Field label="Nova senha" id="pn"><input id="pn" type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></Field>
          <Field label="Confirmar" id="pf"><input id="pf" type="password" autoComplete="new-password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} /></Field>
          {pw.next && pw.confirm && pw.next !== pw.confirm && <div className="alert warn small">As senhas não conferem.</div>}
          <button className="btn" disabled={act.busy || !pw.next || pw.next !== pw.confirm} onClick={async () => {
            const r = await act.run(() => adminApi.post('/auth/password', { current: pw.current, next: pw.next }), 'Senha alterada. Entre novamente.');
            if (r) { adminToken.clear(); setTimeout(() => window.dispatchEvent(new CustomEvent('metrick:admin-logout')), 1200); }
          }}>Alterar senha</button>
        </section>
      </div>
      <section className="card" style={{ marginTop: 12 }}>
        <h2>Auditoria</h2>
        <Loading error={audit.error} loading={audit.loading && !audit.data}>
          <div className="table-wrap"><table><thead><tr><th>Quando</th><th>Quem</th><th>Ação</th><th>Registro</th><th>Detalhes</th></tr></thead><tbody>
            {audit.data?.map((a) => <tr key={a.id}><td className="small">{fmtTs(a.created_at)}</td><td>{a.username ?? 'sistema'}</td><td>{a.action}</td><td className="small">{a.entity} {a.entity_id ?? ''}</td><td><details className="small"><summary>ver</summary><Json v={a.details} /></details></td></tr>)}
          </tbody></table></div>
        </Loading>
      </section>
    </div>
  );
}
