import { useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { adminApi, adminToken } from '../lib/api';
import { ErrorBox, Field, Spinner } from '../components/ui';
import { Summary } from './Summary';
import { Regions } from './Regions';
import { Fares } from './Fares';
import { CostParams } from './CostParams';
import { Datasets } from './Datasets';
import { Community } from './Community';
import { PriceStudy } from './PriceStudy';
import { Users } from './Users';

interface Me { id: number; username: string; displayName: string }
const SECTIONS = [['resumo', 'Resumo'], ['regioes', 'Cidades e regiões'], ['transporte', 'Transporte'], ['custos', 'Tarifas e cálculos'], ['dados', 'Dados e indicadores'],
  ['comunidade', 'Comunidade e avisos'], ['estudo', 'Estudo de preços'], ['acesso', 'Acesso e auditoria']] as const;

/** Painel administrativo protegido. Token de sessão só em sessionStorage (fecha com a aba); sem cookies. */
export default function Admin() {
  const [me, setMe] = useState<Me | null | undefined>(adminToken.get() ? undefined : null);
  useEffect(() => {
    if (adminToken.get()) adminApi.get<Me>('/auth/me').then(setMe).catch(() => { adminToken.clear(); setMe(null); });
    const out = () => setMe(null);
    window.addEventListener('metrick:admin-logout', out);
    return () => window.removeEventListener('metrick:admin-logout', out);
  }, []);
  useEffect(() => { document.title = 'MetriCK · Administração'; return () => { document.title = 'MetriCK'; }; }, []);
  if (me === undefined) return <div className="page"><Spinner /></div>;
  if (!me) return <Login onLogin={setMe} />;
  return (
    <div className="admin">
      <aside aria-label="Seções da administração">
        <p className="small muted">Conectado como <strong>{me.displayName || me.username}</strong></p>
        {SECTIONS.map(([k, v]) => <NavLink key={k} to={`/admin/${k}`}>{v}</NavLink>)}
        <button className="btn small ghost" style={{ marginTop: 12 }} onClick={async () => { await adminApi.post('/auth/logout').catch(() => {}); adminToken.clear(); setMe(null); }}>Sair</button>
      </aside>
      <section className="content">
        <Routes>
          <Route index element={<Navigate to="resumo" replace />} />
          <Route path="resumo" element={<Summary />} />
          <Route path="regioes" element={<Regions />} />
          <Route path="transporte" element={<Fares />} />
          <Route path="custos" element={<CostParams />} />
          <Route path="dados" element={<Datasets />} />
          <Route path="comunidade" element={<Community />} />
          <Route path="estudo" element={<PriceStudy />} />
          <Route path="acesso" element={<Users me={me} />} />
          <Route path="*" element={<Navigate to="resumo" replace />} />
        </Routes>
      </section>
    </div>
  );
}

function Login({ onLogin }: { onLogin: (m: Me) => void }) {
  const [u, setU] = useState('');
  const [p, setP] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError(null);
    try {
      const r = await adminApi.post<{ token: string; admin: Me }>('/auth/login', { username: u, password: p });
      adminToken.set(r.token); setP(''); onLogin(r.admin);
    } catch (err) { setError(err); } finally { setBusy(false); }
  }
  return (
    <div className="page" style={{ maxWidth: 420 }}>
      <section className="card">
        <h1>Entrada protegida</h1>
        <p className="small muted">Acesso restrito à equipe responsável pelos dados. Tentativas são limitadas e registradas.</p>
        <form onSubmit={submit}>
          <Field label="Usuário" id="au"><input id="au" autoComplete="username" value={u} onChange={(e) => setU(e.target.value)} required /></Field>
          <Field label="Senha" id="ap"><input id="ap" type="password" autoComplete="current-password" value={p} onChange={(e) => setP(e.target.value)} required /></Field>
          <ErrorBox error={error} />
          <button className="btn primary" disabled={busy} style={{ width: '100%' }}>{busy ? 'Entrando…' : 'Entrar'}</button>
        </form>
      </section>
    </div>
  );
}
