import { useState } from 'react';
import { Field, StatusBadge } from '../components/ui';
import { brl } from '../lib/format';
import { adminApi, fmtD, fmtTs, Json, Loading, today, useAction, useAdmin } from './common';

const HELP: Record<string, string> = {
  flagFare: 'Bandeirada (R$)', perKm: 'R$ por km (bandeira 1)', perKmFlag2: 'R$ por km (bandeira 2)', perHourStopped: 'R$ por hora parada', flag2Hours: 'Horário da bandeira 2 (ex.: 20-6)',
  flag2Sundays: 'Bandeira 2 aos domingos e feriados (true/false)', unlockFee: 'Desbloqueio (R$)', perMinute: 'R$ por minuto', includedMinutes: 'Minutos incluídos',
  referenceKmPerLiter: 'Consumo de referência (km/l)', ELECTRICITY: 'kg CO₂ por kWh',
};
const SIM_MODES = ['TAXI', 'BIKE_SHARE', 'CAR', 'MOTO', 'EV', 'RIDE_HAIL', 'MOTO_APP', 'BIKE', 'WALK'];

/** Tarifas e cálculos: rascunho, simulação, publicação e histórico dos parâmetros. Distingue parâmetro oficial, de estudo e de referência. */
export function CostParams() {
  const methods = useAdmin<any[]>('/cost/methods');
  const versions = useAdmin<any[]>('/cost/versions');
  const regions = useAdmin<any[]>('/regions');
  const act = useAction();
  const [method, setMethod] = useState('TAXI_OFFICIAL');
  const m = methods.data?.find((x) => x.code === method);
  const vs = versions.data?.filter((v) => v.method_code === method) ?? [];
  const reload = () => versions.reload();
  return (
    <div>
      <h1>Tarifas e cálculos</h1>
      <p className="small muted">Parâmetros do visitante (consumo, cotação) nunca são publicados aqui. Publicar substitui a versão vigente da mesma região a partir da nova vigência; o histórico é mantido.</p>
      <Loading error={methods.error} loading={methods.loading && !methods.data}>
        <Field label="Método" id="cm"><select id="cm" value={method} onChange={(e) => setMethod(e.target.value)}>
          {methods.data?.map((x) => <option key={x.code} value={x.code}>{x.name} ({x.code}){x.parameterKeys ? '' : ' · sem parâmetros no painel'}</option>)}</select></Field>
        {m && (
          <section className="card">
            <h2>{m.name}</h2>
            <p className="small"><strong>Fórmula:</strong> {m.formula}</p>
            <p className="small"><strong>Premissas:</strong> {m.assumptions}</p>
            <p className="small"><strong>Limites:</strong> {m.limitations}</p>
            {!m.parameterKeys && <div className="alert info small">Os valores deste método vêm de fonte oficial importada (tarifas, ANP) ou do visitante, não do painel.</div>}
          </section>
        )}
      </Loading>
      {act.view}
      {m?.parameterKeys && <Draft method={m} regions={regions.data ?? []} onSaved={reload} />}
      <section className="card" style={{ marginTop: 12 }}>
        <h2>Histórico de versões</h2>
        <Loading error={versions.error} loading={versions.loading && !versions.data}>
          {vs.length === 0 ? <p className="small muted">Nenhuma versão cadastrada. Sem versão publicada, o custo deste método aparece como indisponível ao visitante.</p> : (
            <div className="table-wrap"><table><thead><tr><th>Versão</th><th>Região</th><th>Evidência</th><th>Vigência</th><th>Situação</th><th>Parâmetros</th><th>Fonte</th><th></th></tr></thead><tbody>
              {vs.map((v) => (
                <tr key={v.id}><td>v{v.version}<div className="small muted">{v.created_by} · {fmtTs(v.created_at)}</div></td><td>{v.region_name ?? 'todas'}</td>
                  <td>{({ OFFICIAL: 'Oficial', STUDY: 'Estudo', REFERENCE: 'Referência' } as any)[v.evidence_type]}</td><td className="small">{fmtD(v.valid_from)} a {v.valid_to ? fmtD(v.valid_to) : 'atual'}</td>
                  <td>{v.status}{v.published_at ? <div className="small muted">{fmtTs(v.published_at)}</div> : null}</td><td><Json v={v.params} /></td><td className="small">{v.source}{v.notes ? ` · ${v.notes}` : ''}</td>
                  <td className="row" style={{ flexDirection: 'column', gap: 4 }}>
                    <Simulate versionId={v.id} methodCode={v.method_code} />
                    {v.status === 'DRAFT' && <button className="btn small primary" disabled={act.busy} onClick={() => act.run(() => adminApi.post(`/cost/versions/${v.id}/publish`), 'Publicado. Já vale nas próximas consultas.', `Publicar v${v.version} de ${v.method_code}? Ela passará a ser usada pelo público.`).then((r) => r && reload())}>Publicar</button>}
                    {v.status !== 'RETIRED' && <button className="btn small ghost" disabled={act.busy} onClick={() => act.run(() => adminApi.post(`/cost/versions/${v.id}/retire`), 'Aposentada.', 'Aposentar esta versão?').then((r) => r && reload())}>Aposentar</button>}
                  </td></tr>
              ))}
            </tbody></table></div>
          )}
        </Loading>
      </section>
    </div>
  );
}

function Draft({ method, regions, onSaved }: { method: any; regions: any[]; onSaved: () => void }) {
  const act = useAction();
  const [p, setP] = useState<Record<string, string>>({});
  const [f, setF] = useState({ evidenceType: 'OFFICIAL', source: '', validFrom: today(), validTo: '', notes: '', regionId: '' });
  return (
    <section className="card" style={{ marginTop: 12 }}>
      <h2>Novo rascunho</h2>
      <div className="grid-3">
        {method.parameterKeys.map((k: string) => <Field key={k} label={HELP[k] ?? k} id={'p' + k}><input id={'p' + k} value={p[k] ?? ''} onChange={(e) => setP({ ...p, [k]: e.target.value })} /></Field>)}
      </div>
      <div className="grid-3">
        <Field label="Tipo de evidência" id="et"><select id="et" value={f.evidenceType} onChange={(e) => setF({ ...f, evidenceType: e.target.value })}>
          <option value="OFFICIAL">Oficial (decreto, portaria, tabela)</option><option value="STUDY">Estudo</option><option value="REFERENCE">Referência técnica</option></select></Field>
        <Field label="Região" id="rg"><select id="rg" value={f.regionId} onChange={(e) => setF({ ...f, regionId: e.target.value })}><option value="">Todas</option>{regions.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></Field>
        <Field label="Vigente desde" id="vf"><input id="vf" type="date" value={f.validFrom} onChange={(e) => setF({ ...f, validFrom: e.target.value })} /></Field>
        <Field label="Vigente até" id="vt"><input id="vt" type="date" value={f.validTo} onChange={(e) => setF({ ...f, validTo: e.target.value })} /></Field>
      </div>
      <Field label="Fonte e evidência (documento, URL, data)" id="src"><textarea id="src" rows={2} value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} /></Field>
      <Field label="Observações internas" id="nt"><input id="nt" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      {act.view}
      <button className="btn" disabled={act.busy} onClick={() => act.run(() => adminApi.post('/cost/versions', { methodCode: method.code, params: p, ...f, regionId: f.regionId ? Number(f.regionId) : null }),
        'Rascunho criado. Simule antes de publicar.').then((r) => r && (setP({}), onSaved()))}>Salvar rascunho</button>
    </section>
  );
}

function Simulate({ versionId, methodCode }: { versionId: number; methodCode: string }) {
  const def = methodCode === 'TAXI_OFFICIAL' ? 'TAXI' : methodCode === 'BIKE_SHARE' ? 'BIKE_SHARE' : methodCode === 'MOTO_FUEL' ? 'MOTO' : 'CAR';
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ mode: def, km: '8', min: '20', at: today() + 'T21:00' });
  const act = useAction();
  const [res, setRes] = useState<any>(null);
  if (!open) return <button className="btn small" onClick={() => setOpen(true)}>Simular</button>;
  return (
    <div className="card" style={{ minWidth: 260 }}>
      <div className="grid-2">
        <Field label="Modo" id={'sm' + versionId}><select id={'sm' + versionId} value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}>{SIM_MODES.map((m) => <option key={m}>{m}</option>)}</select></Field>
        <Field label="Quando" id={'sa' + versionId}><input id={'sa' + versionId} type="datetime-local" value={f.at} onChange={(e) => setF({ ...f, at: e.target.value })} /></Field>
        <Field label="km" id={'sk' + versionId}><input id={'sk' + versionId} value={f.km} onChange={(e) => setF({ ...f, km: e.target.value })} /></Field>
        <Field label="min" id={'sn' + versionId}><input id={'sn' + versionId} value={f.min} onChange={(e) => setF({ ...f, min: e.target.value })} /></Field>
      </div>
      <button className="btn small" disabled={act.busy} onClick={async () => setRes(await act.run(() => adminApi.post('/cost/simulate', { versionId, mode: f.mode, distanceMeters: Number(f.km) * 1000, durationSeconds: Number(f.min) * 60, at: f.at,
        origin: { lat: -23.6262, lon: -46.7916 } })))}>Calcular</button>
      {act.view}
      {res && <div className="small"><p>{res.simulatedWith}: <strong>{res.cost.total != null ? brl(res.cost.total) : res.cost.subtotalKnown != null ? `≥ ${brl(res.cost.subtotalKnown)}` : 'indisponível'}</strong> <StatusBadge status={res.cost.status} /></p>
        <ul>{res.cost.items.map((i: any, k: number) => <li key={k}>{i.label}: {i.amount != null ? brl(i.amount) : 'desconhecido'} ({i.status})</li>)}</ul>
        {res.cost.unknownItems.length > 0 && <p>Faltando: {res.cost.unknownItems.join('; ')}</p>}</div>}
      <p className="small muted">Simulação com ponto no centro de Taboão da Serra (combustível ANP do município).</p>
    </div>
  );
}
