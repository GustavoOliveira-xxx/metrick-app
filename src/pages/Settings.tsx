import { useEffect, useState } from 'react';
import { Field, Section } from '../components/ui';
import { MODE_LABEL } from '../lib/format';
import { local, prefs } from '../lib/local';
import { ALL_MODES, DEFAULT_MODES, settings } from '../lib/query';
import { setTheme } from '../lib/theme';
import { checkFavoriteAlerts } from '../lib/alerts';

/** Preferências locais: aparência, acessibilidade, modalidades padrão, privacidade e notificações. */
export default function Settings() {
  const [theme, setT] = useState(localStorage.getItem('metrick.theme') ?? 'system');
  const [contrast, setContrast] = useState(localStorage.getItem('metrick.contrast') === 'high');
  const [scale, setScale] = useState(Number(localStorage.getItem('metrick.fontScale') ?? 100));
  const [modes, setModes] = useState(settings.modes());
  const [payment, setPayment] = useState(settings.payment());
  const [history, setHistory] = useState(settings.history());
  const [notif, setNotif] = useState(prefs.get('notifications', false));
  const [perm, setPerm] = useState(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);
  const [msg, setMsg] = useState<string | null>(null);
  const [installEvt, setInstallEvt] = useState<any>(null);
  useEffect(() => { const h = (e: any) => { e.preventDefault(); setInstallEvt(e); }; addEventListener('beforeinstallprompt', h); return () => removeEventListener('beforeinstallprompt', h); }, []);

  const applyScale = (v: number) => { setScale(v); localStorage.setItem('metrick.fontScale', String(v)); document.documentElement.style.fontSize = v + '%'; };
  const applyContrast = (v: boolean) => { setContrast(v); if (v) { localStorage.setItem('metrick.contrast', 'high'); document.documentElement.dataset.contrast = 'high'; } else { localStorage.removeItem('metrick.contrast'); delete document.documentElement.dataset.contrast; } };
  async function toggleNotif(v: boolean) {
    if (v) {
      if (typeof Notification === 'undefined') { setMsg('Este navegador não oferece notificações.'); return; }
      const p = await Notification.requestPermission(); setPerm(p);
      if (p !== 'granted') { setMsg('Permissão não concedida pelo navegador. Nada foi ativado.'); return; }
    }
    setNotif(v); prefs.set('notifications', v);
    if (v) checkFavoriteAlerts();
  }
  async function wipe() {
    if (!confirm('Apagar favoritos, endereços, rotinas, veículos, histórico e preferências deste dispositivo?')) return;
    await local.clearAll().catch(() => {});
    Object.keys(localStorage).filter((k) => k.startsWith('metrick.')).forEach((k) => localStorage.removeItem(k));
    if ('caches' in window) for (const k of await caches.keys()) await caches.delete(k);
    setMsg('Dados locais apagados.'); setTimeout(() => location.reload(), 800);
  }

  return (
    <div className="page">
      <h1>Configurações</h1>
      {msg && <div className="alert info" role="status">{msg}</div>}
      <div className="grid-2" style={{ alignItems: 'start' }}>
        <Section title="Aparência e acessibilidade">
          <Field label="Tema" id="th"><select id="th" value={theme} onChange={(e) => { setT(e.target.value); setTheme(e.target.value as any); }}>
            <option value="system">Seguir o sistema</option><option value="light">Claro</option><option value="dark">Escuro</option></select></Field>
          <label className="chip"><input type="checkbox" checked={contrast} onChange={(e) => applyContrast(e.target.checked)} /> Contraste reforçado</label>
          <Field label={`Tamanho do texto: ${scale}%`} id="fs"><input id="fs" type="range" min={90} max={130} step={5} value={scale} onChange={(e) => applyScale(Number(e.target.value))} /></Field>
        </Section>
        <Section title="Comparação">
          <fieldset><legend>Modalidades marcadas por padrão</legend>
            <div className="chips">{ALL_MODES.map((m) => <label key={m} className={`chip ${modes.includes(m) ? 'on' : ''}`}><input type="checkbox" checked={modes.includes(m)}
              onChange={() => { const n = modes.includes(m) ? modes.filter((x) => x !== m) : [...modes, m]; setModes(n); prefs.set('modes', n); }} />{MODE_LABEL[m]}</label>)}</div>
            <button className="btn small ghost" onClick={() => { setModes(DEFAULT_MODES); prefs.set('modes', DEFAULT_MODES); }}>Restaurar padrão</button>
          </fieldset>
          <Field label="Pagamento no coletivo" id="pp"><select id="pp" value={payment} onChange={(e) => { setPayment(e.target.value); prefs.set('payment', e.target.value); }}>
            <option value="CARD">Cartão de transporte</option><option value="VALE_TRANSPORTE">Vale-transporte</option><option value="NO_INTEGRATION">Sem integração</option></select></Field>
          <p className="small muted">Consumo e combustível dos veículos ficam em <a href="/rotinas">Rotinas</a> ou nos parâmetros da comparação.</p>
        </Section>
        <Section title="Privacidade">
          <label className="chip"><input type="checkbox" checked={history} onChange={(e) => { setHistory(e.target.checked); prefs.set('history', e.target.checked); }} /> Guardar histórico de consultas neste dispositivo</label>
          <p className="small muted">Desligado por padrão. Origens e destinos nunca são guardados no servidor. Links compartilhados levam só origem, destino, horário e modalidades.</p>
          <button className="btn" onClick={wipe}>Apagar todos os dados locais</button>
        </Section>
        <Section title="Notificações e instalação">
          <label className="chip"><input type="checkbox" checked={notif && perm === 'granted'} onChange={(e) => toggleNotif(e.target.checked)} disabled={perm === 'unsupported'} /> Avisar sobre alterações nas linhas dos meus favoritos</label>
          <p className="small muted">Opcional. A verificação acontece quando você abre o MetriCK; não há cadastro nem envio de dados pessoais. {perm === 'denied' && 'O navegador está bloqueando notificações deste site; libere nas configurações do navegador.'}</p>
          {installEvt ? <button className="btn" onClick={() => { installEvt.prompt(); setInstallEvt(null); }}>Instalar o MetriCK</button>
            : <p className="small muted">Para instalar, use “Adicionar à tela inicial” no menu do navegador. Depois de instalado, os dados salvos continuam acessíveis sem conexão.</p>}
        </Section>
      </div>
    </div>
  );
}
