import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ErrorBox, Field, Spinner, StatusBadge, Wordmark } from '../components/ui';
import { api } from '../lib/api';
import { date, dateTime, STATUS_HELP, STATUS_LABEL } from '../lib/format';

const TABS: Record<string, string> = { sobre: 'O MetriCK', fontes: 'Fontes e licenças', metodos: 'Como calculamos', contribuir: 'Contribuir', privacidade: 'Privacidade e termos' };

/** Institucional, transparência de fontes e métodos, contribuições e termos. */
export default function About() {
  const [sp, setSp] = useSearchParams();
  const tab = TABS[sp.get('aba') ?? ''] ? sp.get('aba')! : 'sobre';
  return (
    <div className="page">
      <h1>Sobre o <Wordmark /></h1>
      <div className="tabs" role="tablist">
        {Object.entries(TABS).map(([k, v]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setSp({ aba: k })}>{v}</button>)}
      </div>
      {tab === 'sobre' && <AboutTab />}
      {tab === 'fontes' && <Sources />}
      {tab === 'metodos' && <Methods />}
      {tab === 'contribuir' && <Contribute />}
      {tab === 'privacidade' && <Privacy />}
    </div>
  );
}

function AboutTab() {
  return (
    <div className="grid-2" style={{ alignItems: 'start' }}>
      <section className="card">
        <h2>Inteligência em cada trajeto</h2>
        <p>O MetriCK é um produto da Conscious Knowledge que reúne dados públicos de mobilidade para responder, com transparência, quanto custa e quanto demora cada forma de se deslocar.</p>
        <p>Começamos por <strong>Taboão da Serra (SP)</strong>, com trajetos que podem seguir para municípios vizinhos quando há dados. A configuração por região permite ampliar a cobertura sem refazer o produto.</p>
        <p>É gratuito e não exige conta.</p>
      </section>
      <section className="card">
        <h2>Natureza dos valores</h2>
        <ul style={{ listStyle: 'none', padding: 0 }}>{Object.keys(STATUS_LABEL).map((s) => <li key={s} style={{ marginBottom: 6 }}><StatusBadge status={s} /> <span className="small">{STATUS_HELP[s]}</span></li>)}</ul>
        <p className="small muted">Quando um dado não existe, o MetriCK diz isso. Valor desconhecido nunca é tratado como R$ 0,00.</p>
      </section>
      <section className="card">
        <h2>Limites atuais</h2>
        <ul className="small">
          <li>Horários do coletivo: linhas metropolitanas ARTESP/EMTU e linhas de ônibus e trilhos do arquivo GTFS SPTrans. As partidas por intervalo são estimadas.</li>
          <li>Sem posição de ônibus em tempo real; horários são programados.</li>
          <li>Carro por aplicativo: o MetriCK não consulta empresas de aplicativo. Os valores vêm de cotação informada por você, simulação com seus parâmetros ou estimativa independente publicada a partir de observações voluntárias.</li>
          <li>Táxi, bicicleta compartilhada e fatores de emissão dependem de parâmetros oficiais publicados pela administração.</li>
          <li>Rotas de carro, moto e bicicleta dependem de um serviço de roteamento gratuito com cota diária; quando a cota acaba, mostramos o aviso.</li>
        </ul>
      </section>
    </div>
  );
}

function Sources() {
  const [s, setS] = useState<any[] | null>(null);
  const [st, setSt] = useState<any>(null);
  const [e, setE] = useState<unknown>(null);
  useEffect(() => { api.get<any[]>('/sources').then(setS).catch(setE); api.get('/status').then(setSt).catch(() => {}); }, []);
  if (e) return <ErrorBox error={e} />;
  if (!s) return <Spinner />;
  return (
    <div className="grid">
      {st && (
        <section className="card">
          <h2>Situação dos dados</h2>
          <ul className="small">
            {st.transit?.map((t: any) => <li key={t.code}>{t.code}: coletado em {dateTime(t.collectedAt)}, calendário de {date(t.calendarStart)} a {date(t.calendarEnd)}{t.coversToday ? '' : ' (não cobre hoje)'}.
              {t.daysUntilCalendarEnd != null && t.daysUntilCalendarEnd <= 15 && <strong> Vigência termina em {t.daysUntilCalendarEnd} dia(s).</strong>}</li>)}
            {st.fuelPrices && <li>Combustíveis: {st.fuelPrices.version_label}.</li>}
            {st.fares && <li>Tarifas oficiais: {st.fares.products} tarifas, atualizadas em {dateTime(st.fares.updated)}.</li>}
            <li>Rotas viárias e de bicicleta: {st.roadRouting?.configured ? 'openrouteservice (HeiGIT), plano gratuito' : 'indisponíveis no momento (serviço de roteamento não configurado)'}.</li>
          </ul>
        </section>
      )}
      {s.map((x) => (
        <section key={x.code} className="card">
          <h3>{x.name}</h3>
          <p className="small">{x.description}</p>
          <p className="small muted">{x.publisher}{x.license ? ` · Licença: ${x.license}` : ''}{x.attribution ? ` · ${x.attribution}` : ''}{x.url && <> · <a href={x.url} target="_blank" rel="noopener noreferrer">site da fonte</a></>}</p>
          {x.active_versions?.length > 0 && <ul className="small">{x.active_versions.map((v: any, i: number) => <li key={i}>{v.version}{v.validFrom ? `, vigência a partir de ${date(v.validFrom)}` : ''}{v.validTo ? ` até ${date(v.validTo)}` : ''}</li>)}</ul>}
        </section>
      ))}
      <section className="card small">
        <h3>Mapa base e software</h3>
        <p>Mapa base OpenFreeMap com dados © colaboradores do OpenStreetMap (ODbL). Renderização MapLibre GL (BSD-3). Rotas viárias: openrouteservice/HeiGIT quando configurado.</p>
        <p>Identidade visual MetriCK e emblema: Conscious Knowledge.</p>
      </section>
    </div>
  );
}

function Methods() {
  const [m, setM] = useState<any[] | null>(null);
  const [e, setE] = useState<unknown>(null);
  useEffect(() => { api.get<any[]>('/cost-methods').then(setM).catch(setE); }, []);
  if (e) return <ErrorBox error={e} />;
  if (!m) return <Spinner />;
  return (
    <div className="grid">
      <section className="card small">
        <h2>Ordenação</h2>
        <p>“Equilíbrio” pondera custo total, tempo de porta a porta, caminhada e baldeações, normalizados entre as alternativas da própria consulta. Alternativas sem custo completo não competem como mais baratas e ficam ao final. Você pode ordenar só por custo ou só por tempo.</p>
        <p>No coletivo, o custo considera as integrações oficiais publicadas e a forma de pagamento. Se uma janela de integração não é publicada, ela não é presumida.</p>
      </section>
      {m.map((x) => (
        <section key={x.code} className="card small">
          <h3>{x.name} {!x.enabled && <span className="muted">(desativado)</span>}</h3>
          <p><strong>Fórmula:</strong> {x.formula}</p>
          {x.assumptions && <p><strong>Premissas:</strong> {x.assumptions}</p>}
          {x.limitations && <p><strong>Limites:</strong> {x.limitations}</p>}
          {x.publishedParameters?.length ? (
            <ul>{x.publishedParameters.map((p: any, i: number) => <li key={i}>Versão {p.version}{p.regionCode ? ` (${p.regionCode})` : ''}: vigente desde {date(p.validFrom)}{p.validTo ? ` até ${date(p.validTo)}` : ''} · {p.evidenceType === 'OFFICIAL' ? 'parâmetro oficial' : 'parâmetro de estudo'} · {typeof p.source === 'string' ? p.source : p.source?.reference ?? p.source?.url ?? ''}</li>)}</ul>
          ) : <p className="muted">Nenhum parâmetro publicado; quando o método precisa de parâmetros, o valor aparece como indisponível.</p>}
        </section>
      ))}
    </div>
  );
}

function Contribute() {
  const [kind, setKind] = useState<'SUGGESTION' | 'PRICE'>('SUGGESTION');
  const [protocol, setProtocol] = useState('');
  const [found, setFound] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  return (
    <div className="grid-2" style={{ alignItems: 'start' }}>
      <section className="card">
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={kind === 'SUGGESTION'} onClick={() => setKind('SUGGESTION')}>Relato ou sugestão</button>
          <button role="tab" aria-selected={kind === 'PRICE'} onClick={() => setKind('PRICE')}>Preço de aplicativo</button>
        </div>
        {kind === 'SUGGESTION' ? <SuggestionForm /> : <PriceForm />}
      </section>
      <section className="card">
        <h2>Acompanhar protocolo</h2>
        <form className="row" onSubmit={async (e) => { e.preventDefault(); setErr(null); setFound(null); try { setFound(await api.get(`/contributions/${encodeURIComponent(protocol.trim())}`)); } catch (x) { setErr(x); } }}>
          <input aria-label="Protocolo" value={protocol} onChange={(e) => setProtocol(e.target.value)} placeholder="CTB-2612-XXXXXX" />
          <button className="btn">Consultar</button>
        </form>
        <ErrorBox error={err} />
        {found && <p>Protocolo {found.protocol}: <strong>{({ PENDING: 'em análise', APPROVED: 'aprovado', REJECTED: 'não aprovado', RESOLVED: 'resolvido', NEEDS_CHECK: 'em verificação' } as any)[found.status] ?? found.status}</strong>, recebido em {date(found.receivedAt)}.</p>}
        <p className="small muted">Contribuições são revisadas antes de qualquer mudança. Observações individuais de preço nunca são exibidas publicamente; só entram em estimativas agregadas com amostra mínima.</p>
      </section>
    </div>
  );
}

function SuggestionForm() {
  const [f, setF] = useState({ type: 'SUGGESTION', targetType: 'OTHER', message: '', consent: false });
  const [res, setRes] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  return res ? <div className="alert ok">Recebido. Protocolo <strong>{res}</strong>.</div> : (
    <form onSubmit={async (e) => { e.preventDefault(); setErr(null); try { setRes((await api.post<any>('/contributions', { ...f, website: '' })).protocol); } catch (x) { setErr(x); } }}>
      <div className="grid-2">
        <Field label="Tipo" id="ct"><select id="ct" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}><option value="SUGGESTION">Sugestão</option><option value="ERROR_REPORT">Erro nos dados</option></select></Field>
        <Field label="Assunto" id="cg"><select id="cg" value={f.targetType} onChange={(e) => setF({ ...f, targetType: e.target.value })}>
          {Object.entries({ ROUTE: 'Linha', STOP: 'Parada', FARE: 'Tarifa', TIMETABLE: 'Horário', MAP: 'Mapa', INDICATOR: 'Indicador', COST: 'Custo', OTHER: 'Outro' }).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
      </div>
      <Field label="Mensagem" id="cm" hint="Sem dados pessoais."><textarea id="cm" rows={5} maxLength={2000} value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} /></Field>
      <label className="row small"><input type="checkbox" checked={f.consent} onChange={(e) => setF({ ...f, consent: e.target.checked })} /> Concordo com a análise do conteúdo, sem identificação.</label>
      <ErrorBox error={err} />
      <button className="btn primary" disabled={!f.consent || f.message.trim().length < 10}>Enviar</button>
    </form>
  );
}

function PriceForm() {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  const [f, setF] = useState<any>({ kind: 'QUOTE', category: 'CAR_STANDARD', provider: '', originZone: '', destinationZone: '', distanceKm: '', durationMin: '', observedDate: today, hour: '8', amount: '', tollIncluded: '', consent: false });
  const [res, setRes] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const n = (v: string) => Number(String(v).replace(',', '.'));
  async function send(e: React.FormEvent) {
    e.preventDefault(); setErr(null);
    try {
      setRes(await api.post('/contributions', { type: 'PRICE_OBSERVATION', consent: f.consent, website: '', observation: { kind: f.kind, category: f.category, provider: f.provider || null,
        originZone: f.originZone || null, destinationZone: f.destinationZone || null, distanceMeters: n(f.distanceKm) * 1000, durationSeconds: n(f.durationMin) * 60, observedDate: f.observedDate,
        hourBand: Number(f.hour), weekday: new Date(f.observedDate + 'T12:00:00').getDay(), amount: n(f.amount), tollIncluded: f.tollIncluded === '' ? null : f.tollIncluded === 'yes' } }));
    } catch (x) { setErr(x); }
  }
  if (res) return <div className="alert ok">Obrigado. Protocolo <strong>{res.protocol}</strong>{res.status === 'NEEDS_CHECK' ? ' (marcado para verificação)' : ''}.</div>;
  return (
    <form onSubmit={send}>
      <p className="small muted">Informe um preço que você viu ou pagou em aplicativo. Use só bairro ou região aproximada, nunca o endereço. Os dados alimentam uma estimativa independente, publicada apenas com amostra suficiente.</p>
      <div className="grid-2">
        <Field label="Tipo" id="pk"><select id="pk" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="QUOTE">Cotação vista</option><option value="PAID">Valor pago</option></select></Field>
        <Field label="Categoria" id="pc"><select id="pc" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}><option value="CAR_STANDARD">Carro, categoria básica</option><option value="CAR_COMFORT">Carro, categoria superior</option><option value="MOTO">Moto</option></select></Field>
        <Field label="Aplicativo (opcional)" id="pp"><input id="pp" value={f.provider} maxLength={64} onChange={(e) => setF({ ...f, provider: e.target.value })} /></Field>
        <Field label="Valor (R$)" id="pa"><input id="pa" inputMode="decimal" required value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        <Field label="Distância informada (km)" id="pd"><input id="pd" inputMode="decimal" required value={f.distanceKm} onChange={(e) => setF({ ...f, distanceKm: e.target.value })} /></Field>
        <Field label="Duração informada (min)" id="pt"><input id="pt" inputMode="decimal" required value={f.durationMin} onChange={(e) => setF({ ...f, durationMin: e.target.value })} /></Field>
        <Field label="Data" id="po"><input id="po" type="date" max={today} value={f.observedDate} onChange={(e) => setF({ ...f, observedDate: e.target.value })} /></Field>
        <Field label="Hora aproximada" id="ph"><select id="ph" value={f.hour} onChange={(e) => setF({ ...f, hour: e.target.value })}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}h</option>)}</select></Field>
        <Field label="Região de origem (opcional)" id="pz1" hint="Ex.: Centro-Taboao"><input id="pz1" maxLength={20} value={f.originZone} onChange={(e) => setF({ ...f, originZone: e.target.value })} /></Field>
        <Field label="Região de destino (opcional)" id="pz2"><input id="pz2" maxLength={20} value={f.destinationZone} onChange={(e) => setF({ ...f, destinationZone: e.target.value })} /></Field>
        <Field label="Pedágio incluído?" id="pti"><select id="pti" value={f.tollIncluded} onChange={(e) => setF({ ...f, tollIncluded: e.target.value })}><option value="">Não sei</option><option value="yes">Sim</option><option value="no">Não</option></select></Field>
      </div>
      <label className="row small"><input type="checkbox" checked={f.consent} onChange={(e) => setF({ ...f, consent: e.target.checked })} /> Concordo com o uso agregado e anônimo desta observação.</label>
      <ErrorBox error={err} />
      <button className="btn primary" disabled={!f.consent}>Enviar observação</button>
    </form>
  );
}

function Privacy() {
  return (
    <div className="grid-2" style={{ alignItems: 'start' }}>
      <section className="card small">
        <h2>Privacidade</h2>
        <ul>
          <li>Não há contas de visitante. Favoritos, endereços, rotinas, veículos e histórico ficam só no seu dispositivo e podem ser apagados em Configurações.</li>
          <li>Origem e destino são enviados apenas para calcular a resposta e não são gravados no servidor. Registros técnicos guardam só contadores agregados de uso.</li>
          <li>Buscas de endereço podem ser repassadas ao serviço de geocodificação gratuito (openrouteservice/HeiGIT) sem identificação.</li>
          <li>Contribuições são anônimas; mensagens com e-mail, telefone ou documento são recusadas.</li>
          <li>Notificações são opcionais e dependem de permissão do navegador.</li>
        </ul>
      </section>
      <section className="card small">
        <h2>Termos de uso</h2>
        <ul>
          <li>O MetriCK é informativo. Tarifas, horários e preços podem mudar sem aviso; confirme com o operador antes de decisões importantes.</li>
          <li>Estimativas têm incerteza e são identificadas como tal. Cotações de aplicativo são de responsabilidade de quem as informa.</li>
          <li>Dados de terceiros seguem as licenças das fontes listadas em “Fontes e licenças”.</li>
          <li>O nome MetriCK, a identidade visual e o emblema pertencem à Conscious Knowledge.</li>
        </ul>
      </section>
    </div>
  );
}
