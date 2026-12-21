import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import PlaceInput from '../components/PlaceInput';
import { Empty, ErrorBox, Field, Section, Spinner, StatusBadge } from '../components/ui';
import { api } from '../lib/api';
import { brl, dateTime, MODE_LABEL } from '../lib/format';
import { local, prefs, uid } from '../lib/local';
import { encodeShare, settings } from '../lib/query';
import type { CompareResponse, Place } from '../lib/types';

interface Fav { id: string; name: string; origin: Place; destination: Place; modes?: string[]; routeIds?: string[]; lastTotal: number | null; lastStatus: string | null; lastTitle: string | null; createdAt: string }
interface Routine { id: string; name: string; favoriteId: string; days: number; roundTrip: boolean; title: string | null; unitCost: number | null; subtotal: number | null; status: string | null; computedAt: string | null }
interface SavedPlace { id: string; name: string; lat: number; lon: number }
interface Vehicle { id: string; name: string; type: 'CAR' | 'MOTO'; kmPerLiter: number; fuel: string }

/** Favoritos, endereços, rotinas com custo mensal e veículos. Tudo fica apenas neste dispositivo (IndexedDB). */
export default function Routines() {
  const [favs, setFavs] = useState<Fav[] | null>(null);
  const [routines, setRoutines] = useState<Routine[]>([]);
  const [places, setPlaces] = useState<SavedPlace[]>([]);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [history, setHistory] = useState<any[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const reload = async () => {
    setFavs(await local.all<Fav>('favorites').catch(() => []));
    setRoutines(await local.all<Routine>('routines').catch(() => []));
    setPlaces(await local.all<SavedPlace>('places').catch(() => []));
    setVehicles(await local.all<Vehicle>('vehicles').catch(() => []));
    setHistory((await local.all<any>('history').catch(() => [])).sort((a, b) => b.at.localeCompare(a.at)));
  };
  useEffect(() => { reload(); }, []);

  async function recompute(r: Routine) {
    const f = favs?.find((x) => x.id === r.favoriteId);
    if (!f) return;
    setBusy(r.id); setError(null);
    try {
      const res = await api.post<CompareResponse>('/journeys/compare', { origin: f.origin, destination: f.destination, modes: f.modes, paymentCondition: settings.payment(), vehiclePreferences: settings.vehicle() });
      const a = res.alternatives.find((x) => x.title === r.title) ?? res.alternatives.find((x) => x.id === res.sorting.orders.CHEAPEST?.[0]) ?? res.alternatives[0];
      await local.put('routines', { ...r, title: a?.title ?? null, unitCost: a?.cost.total ?? null, subtotal: a?.cost.subtotalKnown ?? null, status: a?.cost.status ?? 'UNAVAILABLE', computedAt: new Date().toISOString() });
      await reload();
    } catch (e) { setError(e); } finally { setBusy(null); }
  }

  if (!favs) return <div className="page"><Spinner /></div>;
  return (
    <div className="page">
      <h1>Rotinas</h1>
      <p className="small muted">Favoritos, endereços, rotinas e veículos ficam somente neste dispositivo. Você pode apagar tudo em <Link to="/configuracoes">Configurações</Link>.</p>
      <ErrorBox error={error} />
      <Section title="Trajetos favoritos">
        {favs.length === 0 ? <Empty>Nenhum favorito. Em <Link to="/comparar">Comparar</Link>, escolha uma alternativa e toque em Salvar.</Empty> : (
          <ul style={{ listStyle: 'none', padding: 0 }}>
            {favs.map((f) => (
              <li key={f.id} style={{ borderBottom: '1px solid var(--border)', padding: '8px 0' }}>
                <div className="row between" style={{ flexWrap: 'wrap' }}>
                  <div><strong>{f.name}</strong><div className="small muted">{f.lastTitle ?? 'sem alternativa'} · {f.lastTotal != null ? brl(f.lastTotal) : 'custo indeterminado'} {f.lastStatus && <StatusBadge status={f.lastStatus} />} · salvo em {dateTime(f.createdAt)}</div></div>
                  <div className="row">
                    <Link className="btn small" to={`/comparar?${encodeShare({ origin: f.origin, destination: f.destination, modes: f.modes })}`}>Comparar agora</Link>
                    <button className="btn small" onClick={async () => { await local.put<Routine>('routines', { id: uid(), name: f.name, favoriteId: f.id, days: 22, roundTrip: true, title: f.lastTitle, unitCost: f.lastTotal, subtotal: null, status: f.lastStatus, computedAt: f.createdAt }); reload(); }}>Criar rotina</button>
                    <button className="btn small ghost" onClick={async () => { await local.del('favorites', f.id); reload(); }} aria-label={`Apagar ${f.name}`}>Apagar</button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <div style={{ height: 12 }} />
      <Section title="Custo mensal das rotinas">
        {routines.length === 0 ? <Empty>Crie uma rotina a partir de um favorito para projetar o custo do mês.</Empty> : routines.map((r) => {
          const trips = r.days * (r.roundTrip ? 2 : 1);
          const complete = r.unitCost != null;
          return (
            <div key={r.id} className="card" style={{ boxShadow: 'none', marginBottom: 8 }}>
              <div className="row between" style={{ flexWrap: 'wrap' }}><strong>{r.name}</strong>{r.status && <StatusBadge status={r.status} />}</div>
              <div className="grid-3" style={{ alignItems: 'end' }}>
                <Field label="Dias por mês" id={'d' + r.id}><input id={'d' + r.id} type="number" min={1} max={31} value={r.days} onChange={async (e) => { await local.put('routines', { ...r, days: Math.max(1, Math.min(31, Number(e.target.value) || 1)) }); reload(); }} /></Field>
                <label className="chip"><input type="checkbox" checked={r.roundTrip} onChange={async (e) => { await local.put('routines', { ...r, roundTrip: e.target.checked }); reload(); }} /> Ida e volta</label>
                <div>
                  <div className="small muted">{r.title ?? 'alternativa'} · {trips} viagens</div>
                  <div className="kpi">{complete ? brl(r.unitCost! * trips) : r.subtotal != null ? `≥ ${brl(r.subtotal * trips)}` : 'Indeterminado'}</div>
                  <div className="small muted">{complete ? `${brl(r.unitCost)} por viagem` : 'Falta ao menos um componente do custo.'}</div>
                </div>
              </div>
              <p className="small muted">Valor calculado em {dateTime(r.computedAt)}. A volta usa o mesmo custo da ida (simplificação); horários e tarifas podem mudar. {r.status === 'ESTIMATED' || r.status === 'MIXED' ? 'Inclui valores estimados.' : ''}</p>
              <div className="row">
                <button className="btn small" disabled={busy === r.id} onClick={() => recompute(r)}>{busy === r.id ? 'Recalculando…' : 'Recalcular agora'}</button>
                <button className="btn small ghost" onClick={async () => { await local.del('routines', r.id); reload(); }}>Apagar</button>
              </div>
            </div>
          );
        })}
      </Section>
      <div style={{ height: 12 }} />
      <div className="grid-2" style={{ alignItems: 'start' }}>
        <PlacesBox places={places} reload={reload} />
        <VehiclesBox vehicles={vehicles} reload={reload} />
      </div>
      {history.length > 0 && (
        <>
          <div style={{ height: 12 }} />
          <Section title="Histórico neste dispositivo" actions={<button className="btn small ghost" onClick={async () => { await local.clear('history'); reload(); }}>Apagar histórico</button>}>
            <ul className="small">{history.slice(0, 30).map((h) => <li key={h.id}><Link to={`/comparar?${encodeShare({ origin: h.origin, destination: h.destination, modes: h.modes })}`}>{h.origin.label ?? 'Origem'} → {h.destination.label ?? 'Destino'}</Link> <span className="muted">{dateTime(h.at)}</span></li>)}</ul>
          </Section>
        </>
      )}
    </div>
  );
}

function PlacesBox({ places, reload }: { places: SavedPlace[]; reload: () => void }) {
  const [p, setP] = useState<Place | null>(null);
  const [name, setName] = useState('');
  return (
    <Section title="Endereços salvos">
      {places.length === 0 && <p className="small muted">Salve endereços frequentes (ex.: Casa, Trabalho) para preencher a busca mais rápido.</p>}
      <ul className="small">{places.map((x) => <li key={x.id}>{x.name} <button className="btn small ghost" onClick={async () => { await local.del('places', x.id); reload(); }}>Apagar</button></li>)}</ul>
      <Field label="Nome" id="pn"><input id="pn" value={name} onChange={(e) => setName(e.target.value)} placeholder="Casa, Trabalho…" maxLength={40} /></Field>
      <PlaceInput label="Local" value={p} onChange={setP} allowGeolocation />
      <button className="btn small" disabled={!p || !name.trim()} onClick={async () => { await local.put('places', { id: uid(), name: name.trim(), lat: p!.lat, lon: p!.lon }); setP(null); setName(''); reload(); }}>Salvar endereço</button>
    </Section>
  );
}

function VehiclesBox({ vehicles, reload }: { vehicles: Vehicle[]; reload: () => void }) {
  const [v, setV] = useState({ name: '', type: 'CAR', kmPerLiter: '', fuel: 'GASOLINA_COMUM' });
  const def = prefs.get<Record<string, any>>('vehicle', {});
  function useAsDefault(x: Vehicle) {
    const cur = settings.vehicle();
    prefs.set('vehicle', x.type === 'CAR' ? { ...cur, carKmPerLiter: x.kmPerLiter, carFuel: x.fuel } : { ...cur, motoKmPerLiter: x.kmPerLiter, motoFuel: x.fuel });
    reload();
  }
  return (
    <Section title="Veículos">
      <p className="small muted">O consumo informado por você entra no cálculo de carro e moto como valor calculado.</p>
      <ul className="small">{vehicles.map((x) => (
        <li key={x.id}>{x.name} · {MODE_LABEL[x.type]} · {x.kmPerLiter} km/l · {x.fuel.replace('_', ' ').toLowerCase()}
          {(x.type === 'CAR' ? def.carKmPerLiter : def.motoKmPerLiter) === x.kmPerLiter && <span className="muted"> (padrão)</span>}
          <button className="btn small ghost" onClick={() => useAsDefault(x)}>Usar como padrão</button>
          <button className="btn small ghost" onClick={async () => { await local.del('vehicles', x.id); reload(); }}>Apagar</button></li>
      ))}</ul>
      <div className="grid-2">
        <Field label="Nome" id="vn"><input id="vn" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} maxLength={40} /></Field>
        <Field label="Tipo" id="vt"><select id="vt" value={v.type} onChange={(e) => setV({ ...v, type: e.target.value })}><option value="CAR">Carro</option><option value="MOTO">Moto</option></select></Field>
        <Field label="Consumo (km/l)" id="vk"><input id="vk" inputMode="decimal" value={v.kmPerLiter} onChange={(e) => setV({ ...v, kmPerLiter: e.target.value })} /></Field>
        <Field label="Combustível" id="vf"><select id="vf" value={v.fuel} onChange={(e) => setV({ ...v, fuel: e.target.value })}>
          <option value="GASOLINA_COMUM">Gasolina comum</option><option value="GASOLINA_ADITIVADA">Gasolina aditivada</option><option value="ETANOL">Etanol</option><option value="DIESEL_S10">Diesel S10</option><option value="GNV">GNV</option></select></Field>
      </div>
      <button className="btn small" disabled={!v.name.trim() || !(Number(v.kmPerLiter.replace(',', '.')) > 0)} onClick={async () => {
        await local.put('vehicles', { id: uid(), name: v.name.trim(), type: v.type, kmPerLiter: Number(v.kmPerLiter.replace(',', '.')), fuel: v.fuel }); setV({ ...v, name: '', kmPerLiter: '' }); reload(); }}>Adicionar veículo</button>
    </Section>
  );
}
