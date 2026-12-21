import { useState, type FormEvent } from 'react';
import PlaceInput from './PlaceInput';
import { Field } from './ui';
import { MODE_LABEL, nowLocalInput } from '../lib/format';
import { ALL_MODES, settings } from '../lib/query';
import { prefs } from '../lib/local';
import type { CompareQuery, Place } from '../lib/types';

export interface FormState { origin: Place | null; destination: Place | null; when: string; modes: string[] }
interface Props {
  initial?: Partial<FormState>; onSubmit: (q: CompareQuery) => void; busy?: boolean; compact?: boolean;
  picking?: 'origin' | 'destination' | null; onPick?: (which: 'origin' | 'destination' | null) => void; value?: FormState; onChange?: (s: FormState) => void;
}

/** Monta a consulta: lugares, momento, modalidades e parâmetros individuais (guardados só neste dispositivo). */
export default function CompareForm({ initial, onSubmit, busy, compact, picking, onPick, value, onChange }: Props) {
  const [own, setOwn] = useState<FormState>({ origin: initial?.origin ?? null, destination: initial?.destination ?? null, when: initial?.when ?? nowLocalInput(),
    modes: initial?.modes ?? settings.modes() });
  const st = value ?? own;
  const set = (p: Partial<FormState>) => { const n = { ...st, ...p }; if (onChange) onChange(n); else setOwn(n); };
  const [adv, setAdv] = useState<Record<string, any>>(() => ({ payment: settings.payment(), passengers: 1, parking: '', toll: '', economic: false, wheelchair: false, quote: '', simBase: '',
    simPerKm: '', simPerMin: '', simMinimum: '', ...settings.vehicle() }));
  const [error, setError] = useState<string | null>(null);
  const setA = (k: string, v: any) => setAdv((a: any) => ({ ...a, [k]: v }));
  const n = (v: any) => (v === '' || v == null ? undefined : Number(String(v).replace(',', '.')));

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!st.origin || !st.destination) { setError('Informe origem e destino (busca, mapa ou localização).'); return; }
    if (!st.modes.length) { setError('Escolha ao menos uma modalidade.'); return; }
    setError(null);
    const vehicle = { carKmPerLiter: n(adv.carKmPerLiter), carFuel: adv.carFuel || undefined, motoKmPerLiter: n(adv.motoKmPerLiter), motoFuel: adv.motoFuel || undefined,
      fuelPricePerLiter: n(adv.fuelPricePerLiter), evKwhPerKm: n(adv.evKwhPerKm), evPricePerKwh: n(adv.evPricePerKwh), evChargingLoss: n(adv.evChargingLoss),
      economicCostPerKm: n(adv.economicCostPerKm) };
    prefs.set('vehicle', Object.fromEntries(Object.entries({ ...vehicle, carFuel: adv.carFuel, motoFuel: adv.motoFuel }).filter(([, v]) => v != null && v !== '')));
    prefs.set('payment', adv.payment);
    onSubmit({ origin: st.origin, destination: st.destination, departureAt: st.when, modes: st.modes, paymentCondition: adv.payment, passengers: Number(adv.passengers) || 1,
      parkingCost: n(adv.parking), tollCost: n(adv.toll), includeEconomicCost: adv.economic, wheelchair: adv.wheelchair, vehiclePreferences: vehicle,
      rideHail: { quoteAmount: n(adv.quote), quoteObservedAt: n(adv.quote) ? nowLocalInput() : undefined, simBase: n(adv.simBase), simPerKm: n(adv.simPerKm), simPerMin: n(adv.simPerMin),
        simMinimum: n(adv.simMinimum) } });
  }
  const toggle = (m: string) => set({ modes: st.modes.includes(m) ? st.modes.filter((x) => x !== m) : [...st.modes, m] });

  return (
    <form onSubmit={submit} noValidate>
      <PlaceInput label="Origem" value={st.origin} onChange={(p) => set({ origin: p })} allowGeolocation focus={st.destination}
        onPickOnMap={onPick ? () => onPick(picking === 'origin' ? null : 'origin') : undefined} picking={picking === 'origin'} />
      <div className="row" style={{ marginTop: -6, marginBottom: 6 }}>
        <button type="button" className="btn small ghost" onClick={() => set({ origin: st.destination, destination: st.origin })} aria-label="Inverter origem e destino">⇅ Inverter</button>
      </div>
      <PlaceInput label="Destino" value={st.destination} onChange={(p) => set({ destination: p })} focus={st.origin}
        onPickOnMap={onPick ? () => onPick(picking === 'destination' ? null : 'destination') : undefined} picking={picking === 'destination'} />
      <Field label="Partida" id="when" hint="Horário de Brasília. Os horários do coletivo vêm da programação oficial (GTFS).">
        <input id="when" type="datetime-local" value={st.when} onChange={(e) => set({ when: e.target.value })} />
      </Field>
      <fieldset>
        <legend>Modalidades</legend>
        <div className="chips">
          {(compact ? ['WALK', 'BIKE', 'CAR', 'MOTO', 'TRANSIT', 'RIDE_HAIL', 'TAXI'] : ALL_MODES).map((m) => (
            <label key={m} className={`chip ${st.modes.includes(m) ? 'on' : ''}`}>
              <input type="checkbox" checked={st.modes.includes(m)} onChange={() => toggle(m)} />{MODE_LABEL[m]}
            </label>
          ))}
        </div>
      </fieldset>
      {!compact && (
        <details>
          <summary>Parâmetros do deslocamento</summary>
          <div className="grid-2">
            <Field label="Pagamento no coletivo" id="pay"><select id="pay" value={adv.payment} onChange={(e) => setA('payment', e.target.value)}>
              <option value="CARD">Cartão de transporte (com integração)</option><option value="VALE_TRANSPORTE">Vale-transporte</option><option value="NO_INTEGRATION">Sem integração</option></select></Field>
            <Field label="Pessoas" id="pax"><input id="pax" type="number" min={1} max={8} value={adv.passengers} onChange={(e) => setA('passengers', e.target.value)} /></Field>
            <Field label="Consumo do carro (km/l)" id="kmpl" hint="Sem este valor, o custo do carro fica incompleto (a menos que haja referência publicada)."><input id="kmpl" inputMode="decimal" value={adv.carKmPerLiter ?? ''} onChange={(e) => setA('carKmPerLiter', e.target.value)} /></Field>
            <Field label="Combustível do carro" id="fuel"><select id="fuel" value={adv.carFuel ?? 'GASOLINA_COMUM'} onChange={(e) => setA('carFuel', e.target.value)}>
              <option value="GASOLINA_COMUM">Gasolina comum</option><option value="GASOLINA_ADITIVADA">Gasolina aditivada</option><option value="ETANOL">Etanol</option><option value="DIESEL_S10">Diesel S10</option><option value="GNV">GNV</option></select></Field>
            <Field label="Consumo da moto (km/l)" id="mkmpl"><input id="mkmpl" inputMode="decimal" value={adv.motoKmPerLiter ?? ''} onChange={(e) => setA('motoKmPerLiter', e.target.value)} /></Field>
            <Field label="Preço do combustível (R$/l)" id="fp" hint="Opcional. Sem ele, usamos a média semanal da ANP do município."><input id="fp" inputMode="decimal" value={adv.fuelPricePerLiter ?? ''} onChange={(e) => setA('fuelPricePerLiter', e.target.value)} /></Field>
            <Field label="Estacionamento (R$)" id="park"><input id="park" inputMode="decimal" value={adv.parking} onChange={(e) => setA('parking', e.target.value)} /></Field>
            <Field label="Pedágio (R$)" id="toll"><input id="toll" inputMode="decimal" value={adv.toll} onChange={(e) => setA('toll', e.target.value)} /></Field>
            <Field label="Elétrico: consumo (kWh/km)" id="ev1"><input id="ev1" inputMode="decimal" value={adv.evKwhPerKm ?? ''} onChange={(e) => setA('evKwhPerKm', e.target.value)} /></Field>
            <Field label="Elétrico: energia (R$/kWh)" id="ev2"><input id="ev2" inputMode="decimal" value={adv.evPricePerKwh ?? ''} onChange={(e) => setA('evPricePerKwh', e.target.value)} /></Field>
            <Field label="Elétrico: perdas de recarga (0 a 0,5)" id="ev3"><input id="ev3" inputMode="decimal" value={adv.evChargingLoss ?? ''} onChange={(e) => setA('evChargingLoss', e.target.value)} /></Field>
            <Field label="Custo econômico (R$/km)" id="eco" hint="Desgaste, manutenção e depreciação; mostrado à parte."><input id="eco" inputMode="decimal" value={adv.economicCostPerKm ?? ''} onChange={(e) => setA('economicCostPerKm', e.target.value)} /></Field>
          </div>
          <label className="chip" style={{ marginBottom: 8 }}><input type="checkbox" checked={adv.economic} onChange={(e) => setA('economic', e.target.checked)} /> Mostrar custo econômico</label>
          <label className="chip" style={{ marginBottom: 8 }}><input type="checkbox" checked={adv.wheelchair} onChange={(e) => setA('wheelchair', e.target.checked)} /> Evitar escadas no acesso ao coletivo</label>
          <fieldset>
            <legend>Carro por aplicativo</legend>
            <p className="small muted">O MetriCK não consulta empresas de aplicativo. Informe uma cotação que você viu, ou parâmetros para simular. Sem isso, o valor só aparece se houver estimativa independente publicada.</p>
            <div className="grid-2">
              <Field label="Cotação vista no app (R$)" id="q"><input id="q" inputMode="decimal" value={adv.quote} onChange={(e) => setA('quote', e.target.value)} /></Field>
              <Field label="Simulação: base (R$)" id="sb"><input id="sb" inputMode="decimal" value={adv.simBase} onChange={(e) => setA('simBase', e.target.value)} /></Field>
              <Field label="Simulação: R$/km" id="sk"><input id="sk" inputMode="decimal" value={adv.simPerKm} onChange={(e) => setA('simPerKm', e.target.value)} /></Field>
              <Field label="Simulação: R$/min" id="sm"><input id="sm" inputMode="decimal" value={adv.simPerMin} onChange={(e) => setA('simPerMin', e.target.value)} /></Field>
              <Field label="Simulação: mínimo (R$)" id="smin"><input id="smin" inputMode="decimal" value={adv.simMinimum} onChange={(e) => setA('simMinimum', e.target.value)} /></Field>
            </div>
          </fieldset>
        </details>
      )}
      {error && <div className="alert warn" role="alert">{error}</div>}
      <button className="btn primary" type="submit" disabled={busy} style={{ width: '100%', marginTop: 8 }}>{busy ? 'Comparando…' : 'Comparar'}</button>
    </form>
  );
}
