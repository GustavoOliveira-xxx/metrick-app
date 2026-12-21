import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { ErrorBox, Field } from './ui';

const TARGETS: Record<string, string> = { ROUTE: 'Linha ou trajeto', STOP: 'Parada', FARE: 'Tarifa', TIMETABLE: 'Horário', MAP: 'Mapa', INDICATOR: 'Indicador', COST: 'Custo calculado', OTHER: 'Outro' };

/** Relato anônimo de erro ou sugestão. Sem dados pessoais; o retorno é apenas um protocolo. */
export default function ReportDialog({ open, onClose, targetType = 'OTHER', targetRef, context }: { open: boolean; onClose: () => void; targetType?: string; targetRef?: string; context?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [type, setType] = useState('ERROR_REPORT');
  const [target, setTarget] = useState(targetType);
  const [message, setMessage] = useState('');
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [protocol, setProtocol] = useState<string | null>(null);
  useEffect(() => { const d = ref.current; if (!d) return; if (open && !d.open) d.showModal(); if (!open && d.open) d.close(); }, [open]);
  useEffect(() => { if (open) { setTarget(targetType); setProtocol(null); setError(null); setMessage(''); } }, [open, targetType]);

  async function send(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError(null);
    try {
      const r = await api.post<{ protocol: string }>('/contributions', { type, targetType: target, targetRef, message: context ? `${message}\n\n[Contexto: ${context}]` : message, consent, website: '' });
      setProtocol(r.protocol);
    } catch (err) { setError(err); } finally { setBusy(false); }
  }
  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby="rep-title" className="card dialog">
      <h2 id="rep-title">Relatar problema ou sugerir</h2>
      {protocol ? (
        <>
          <div className="alert ok" role="status"><p>Recebido. Protocolo <strong>{protocol}</strong>.</p>
            <p className="small">Guarde o protocolo para acompanhar em Sobre. A equipe revisa antes de qualquer mudança pública.</p></div>
          <button className="btn" onClick={onClose}>Fechar</button>
        </>
      ) : (
        <form onSubmit={send}>
          <div className="grid-2">
            <Field label="Tipo" id="rt"><select id="rt" value={type} onChange={(e) => setType(e.target.value)}><option value="ERROR_REPORT">Erro nos dados</option><option value="SUGGESTION">Sugestão</option></select></Field>
            <Field label="Sobre" id="rtg"><select id="rtg" value={target} onChange={(e) => setTarget(e.target.value)}>{Object.entries(TARGETS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          </div>
          {targetRef && <p className="small muted">Referência: {targetRef}</p>}
          <Field label="Descrição" id="rm" hint="Entre 10 e 2.000 caracteres. Não inclua nome, e-mail, telefone, documento ou endereço residencial.">
            <textarea id="rm" rows={5} value={message} onChange={(e) => setMessage(e.target.value)} required minLength={10} maxLength={2000} />
          </Field>
          <input type="text" name="website" tabIndex={-1} autoComplete="off" className="sr-only" aria-hidden="true" />
          <label className="row small"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /> Concordo que o relato seja analisado e possa embasar correções públicas, sem identificação.</label>
          <ErrorBox error={error} />
          <div className="row" style={{ marginTop: 10 }}>
            <button className="btn primary" disabled={busy || !consent || message.trim().length < 10}>{busy ? 'Enviando…' : 'Enviar'}</button>
            <button type="button" className="btn ghost" onClick={onClose}>Cancelar</button>
          </div>
        </form>
      )}
    </dialog>
  );
}
