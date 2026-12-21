import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import CompareForm, { type FormState } from '../components/CompareForm';
import AltCard from '../components/AltCard';
import AltDetails from '../components/AltDetails';
import MapView, { fitTo, upsertGeoJSON, useMapInstance, styleReady } from '../components/MapView';
import ReportDialog from '../components/ReportDialog';
import { ErrorBox, Spinner, StatusBadge } from '../components/ui';
import { api, ApiFailure } from '../lib/api';
import { brl, dateTime, MODE_COLOR, MODE_LABEL, nowLocalInput } from '../lib/format';
import { local, uid } from '../lib/local';
import { decodeShare, encodeShare, settings } from '../lib/query';
import type { CompareQuery, CompareResponse, Place } from '../lib/types';

const SORTS: Record<string, string> = { BALANCED: 'Equilíbrio', CHEAPEST: 'Menor custo', FASTEST: 'Mais rápido' };
interface Snapshot { id: string; savedAt: string; query: CompareQuery; result: CompareResponse }

/** Tela principal: compara alternativas pelo custo total da viagem, tempo e esforço, com mapa sincronizado. */
export default function Compare() {
  const [params, setParams] = useSearchParams();
  const shared = useMemo(() => decodeShare(params), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [form, setForm] = useState<FormState>({ origin: shared.origin ?? null, destination: shared.destination ?? null, when: shared.departureAt ?? nowLocalInput(),
    modes: shared.modes?.length ? shared.modes : settings.modes() });
  const [res, setRes] = useState<CompareResponse | null>(null);
  const [stale, setStale] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [sort, setSort] = useState('BALANCED');
  const [picking, setPicking] = useState<'origin' | 'destination' | null>(null);
  const [view, setView] = useState<'list' | 'map'>('list');
  const [report, setReport] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [lastQuery, setLastQuery] = useState<CompareQuery | null>(null);
  const { map, setMap, styleVersion, setStyleVersion } = useMapInstance();
  const abort = useRef<AbortController | undefined>(undefined);

  const run = useCallback(async (q: CompareQuery) => {
    abort.current?.abort();
    const ac = new AbortController(); abort.current = ac;
    setBusy(true); setError(null); setStale(null); setLastQuery(q);
    setParams(encodeShare(q), { replace: true });
    try {
      const r = await api.post<CompareResponse>('/journeys/compare', q, ac.signal);
      setRes(r); setSel(r.alternatives[0]?.id ?? null); setSort('BALANCED');
      await local.put<Snapshot>('snapshots', { id: 'last-compare', savedAt: new Date().toISOString(), query: q, result: r }).catch(() => {});
      if (settings.history()) await local.put('history', { id: uid(), at: new Date().toISOString(), origin: q.origin, destination: q.destination, modes: q.modes }).catch(() => {});
    } catch (e: any) {
      if (e?.name === 'AbortError') return;
      setError(e); setRes(null);
      if (e instanceof ApiFailure && e.status === 0) {
        const snap = await local.get<Snapshot>('snapshots', 'last-compare').catch(() => undefined);
        if (snap) { setRes(snap.result); setSel(snap.result.alternatives[0]?.id ?? null); setStale(snap.savedAt); }
      }
    } finally { if (abort.current === ac) setBusy(false); }
  }, [setParams]);

  useEffect(() => { // link compartilhado: compara automaticamente
    if (shared.origin && shared.destination) run({ origin: shared.origin, destination: shared.destination, departureAt: shared.departureAt, modes: form.modes,
      paymentCondition: settings.payment(), vehiclePreferences: settings.vehicle() });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const alts = useMemo(() => {
    if (!res) return [];
    const order = res.sorting.orders[sort] ?? res.alternatives.map((a) => a.id);
    return [...res.alternatives].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  }, [res, sort]);
  const selected = alts.find((a) => a.id === sel) ?? null;

  // Mapa: alternativas (selecionada em destaque), origem e destino.
  useEffect(() => {
    if (!map || !styleReady(map)) return;
    const feats: any[] = [];
    for (const a of res?.alternatives ?? []) for (const l of a.orderedLegs) {
      if (!l.geometry?.length) continue;
      const mode = l.route?.mode ?? l.mode;
      feats.push({ type: 'Feature', properties: { sel: a.id === sel ? 1 : 0, walk: ['WALK', 'WHEELCHAIR'].includes(l.mode) ? 1 : 0, color: MODE_COLOR[mode] ?? MODE_COLOR[l.mode] ?? '#f04a2e' },
        geometry: { type: 'LineString', coordinates: l.geometry } });
    }
    feats.sort((x, y) => x.properties.sel - y.properties.sel);
    upsertGeoJSON(map, 'alts', { type: 'FeatureCollection', features: feats }, [
      { id: 'alts-other', type: 'line', filter: ['==', ['get', 'sel'], 0], paint: { 'line-color': '#8a96a3', 'line-width': 3, 'line-opacity': 0.45 }, layout: { 'line-cap': 'round' } },
      { id: 'alts-sel-casing', type: 'line', filter: ['all', ['==', ['get', 'sel'], 1], ['==', ['get', 'walk'], 0]], paint: { 'line-color': '#ffffff', 'line-width': 8 }, layout: { 'line-cap': 'round', 'line-join': 'round' } },
      { id: 'alts-sel', type: 'line', filter: ['all', ['==', ['get', 'sel'], 1], ['==', ['get', 'walk'], 0]], paint: { 'line-color': ['get', 'color'], 'line-width': 5 }, layout: { 'line-cap': 'round', 'line-join': 'round' } },
      { id: 'alts-sel-walk', type: 'line', filter: ['all', ['==', ['get', 'sel'], 1], ['==', ['get', 'walk'], 1]], paint: { 'line-color': ['get', 'color'], 'line-width': 4, 'line-dasharray': [1, 1.5] }, layout: { 'line-cap': 'round' } },
    ]);
    const pts = [form.origin && { p: form.origin, k: 'O' }, form.destination && { p: form.destination, k: 'D' }].filter(Boolean) as { p: Place; k: string }[];
    upsertGeoJSON(map, 'od', { type: 'FeatureCollection', features: pts.map(({ p, k }) => ({ type: 'Feature', properties: { k }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } })) }, [
      { id: 'od-c', type: 'circle', paint: { 'circle-radius': 9, 'circle-color': ['match', ['get', 'k'], 'O', '#16191d', '#f04a2e'], 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } },
      { id: 'od-t', type: 'symbol', layout: { 'text-field': ['get', 'k'], 'text-size': 11, 'text-font': ['Noto Sans Bold'] }, paint: { 'text-color': '#fff' } },
    ]);
  }, [map, styleVersion, res, sel, form.origin, form.destination]);

  useEffect(() => {
    if (!map) return;
    const coords = selected ? selected.orderedLegs.flatMap((l) => l.geometry ?? []) : [];
    if (coords.length) fitTo(map, coords, 60);
    else if (form.origin && form.destination) fitTo(map, [[form.origin.lon, form.origin.lat], [form.destination.lon, form.destination.lat]], 80);
  }, [map, sel, res]); // eslint-disable-line react-hooks/exhaustive-deps

  async function onMapClick(ll: { lng: number; lat: number }) {
    if (!picking) return;
    const which = picking; setPicking(null);
    let label = `${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)}`;
    try { label = (await api.get<{ label: string }>(`/geocode/reverse?lat=${ll.lat}&lon=${ll.lng}`)).label; } catch { /* mantém coordenadas */ }
    setForm((f) => ({ ...f, [which]: { lat: ll.lat, lon: ll.lng, label } }));
    setView('list');
  }
  function flash(m: string) { setToast(m); setTimeout(() => setToast(null), 3500); }
  async function share() {
    if (!lastQuery) return;
    const url = `${location.origin}/comparar?${encodeShare(lastQuery)}`;
    try {
      if (navigator.share) await navigator.share({ title: 'MetriCK: comparação de trajeto', url });
      else { await navigator.clipboard.writeText(url); flash('Link copiado. Ele leva só origem, destino, horário e modalidades; suas preferências não vão junto.'); }
    } catch { /* cancelado */ }
  }
  async function saveFavorite() {
    if (!lastQuery || !res) return;
    const name = prompt('Nome do favorito', `${lastQuery.origin.label ?? 'Origem'} → ${lastQuery.destination.label ?? 'Destino'}`);
    if (!name) return;
    const routeIds = selected?.orderedLegs.map((l) => l.route?.id).filter(Boolean) ?? [];
    await local.put('favorites', { id: uid(), name, origin: lastQuery.origin, destination: lastQuery.destination, modes: lastQuery.modes, routeIds, createdAt: new Date().toISOString(),
      lastTotal: selected?.cost.total ?? null, lastStatus: selected?.cost.status ?? null, lastTitle: selected?.title ?? null });
    flash('Salvo em Rotinas, somente neste dispositivo.');
  }

  return (
    <div className={`split ${view === 'list' ? 'list-only' : ''}`}>
      <div className="panel">
        <h1 className="sr-only">Comparar trajetos</h1>
        <div className="row tabs map-toggle" role="tablist" aria-label="Exibição">
          <button role="tab" aria-selected={view === 'list'} onClick={() => setView('list')}>Lista</button>
          <button role="tab" aria-selected={view === 'map'} onClick={() => setView('map')}>Mapa</button>
        </div>
        <details open={!res} className="card" style={{ marginBottom: 12 }}>
          <summary><strong>{res && form.origin && form.destination ? `${form.origin.label ?? 'Origem'} → ${form.destination.label ?? 'Destino'}` : 'Para onde você vai?'}</strong></summary>
          <CompareForm value={form} onChange={setForm} onSubmit={run} busy={busy} picking={picking}
            onPick={(w) => { setPicking(w); if (w) { setView('map'); flash('Toque no mapa para escolher o ponto.'); } }} />
        </details>
        {busy && <div className="card"><Spinner label="Calculando alternativas com dados oficiais" /></div>}
        <ErrorBox error={error} onRetry={lastQuery ? () => run(lastQuery) : undefined} />
        {stale && <div className="alert warn" role="status">Sem conexão: exibindo a última comparação salva neste dispositivo, de {dateTime(stale)}. Horários e preços podem ter mudado.</div>}
        {res && !busy && <Results res={res} alts={alts} sel={sel} setSel={setSel} sort={sort} setSort={setSort} />}
        {selected && !busy && <AltDetails a={selected} onSave={saveFavorite} onShare={share} onReport={() => setReport(true)} />}
        {!res && !busy && !error && (
          <div className="card small muted">
            <p>O MetriCK compara o <strong>custo total</strong> de cada forma de fazer o trajeto (tarifas, integrações, combustível, taxas) junto com tempo, caminhada e baldeações.</p>
            <p>Cada valor indica sua natureza: oficial, calculado, observado, estimado, misto ou incompleto. Quando não há dado confiável, mostramos isso em vez de inventar um número.</p>
            <p>Origens e destinos não ficam guardados no servidor.</p>
          </div>
        )}
        {toast && <div className="alert info toast" role="status">{toast}</div>}
      </div>
      <div className="mapcol">
        <MapView label="Mapa do trajeto" onMap={setMap} onStyle={() => setStyleVersion((v) => v + 1)} onClick={onMapClick} />
        {picking && <div className="map-overlay" style={{ top: 10, left: 10 }} role="status">Toque no mapa para definir {picking === 'origin' ? 'a origem' : 'o destino'}. <button className="btn small ghost" onClick={() => setPicking(null)}>Cancelar</button></div>}
        {selected && <div className="map-overlay" style={{ bottom: 28, left: 10 }}><strong>{selected.title}</strong> · {selected.cost.total != null ? brl(selected.cost.total) : 'custo indeterminado'}</div>}
      </div>
      <ReportDialog open={report} onClose={() => setReport(false)} targetType="COST" targetRef={selected ? `${selected.title} (${res?.departureAt ?? ''})` : undefined}
        context={selected ? `alternativa ${selected.title}, total ${selected.cost.total ?? 'indeterminado'} ${selected.cost.status}, dados ${selected.routeDataVersion}` : undefined} />
    </div>
  );
}

function Results({ res, alts, sel, setSel, sort, setSort }: { res: CompareResponse; alts: CompareResponse['alternatives']; sel: string | null; setSel: (s: string) => void; sort: string; setSort: (s: string) => void }) {
  const cheapest = res.sorting.orders.CHEAPEST?.[0];
  const fastest = res.sorting.orders.FASTEST?.[0];
  const missing = res.modeStatus.filter((m) => m.status !== 'OK');
  return (
    <div>
      {res.notices.map((n) => <div key={n.id} className={`alert ${n.severity === 'INFO' ? 'info' : 'warn'}`} role="status"><strong>{n.title}</strong><p className="small">{n.body}</p></div>)}
      {res.warnings.map((w, i) => <div key={i} className="alert warn small">{w}</div>)}
      <div className="row between">
        <h2 style={{ margin: 0 }}>{alts.length} alternativa{alts.length === 1 ? '' : 's'}</h2>
        <span className="small muted">{res.regionName}</span>
      </div>
      <div className="sort-bar" role="radiogroup" aria-label="Ordenar por">
        {Object.entries(SORTS).map(([k, v]) => <button key={k} role="radio" aria-checked={sort === k} className={`chip ${sort === k ? 'on' : ''}`} onClick={() => setSort(k)}>{v}</button>)}
      </div>
      {sort === 'BALANCED' && <p className="small muted">Equilíbrio pondera custo ({Math.round(res.sorting.weights.cost * 100)}%), tempo ({Math.round(res.sorting.weights.time * 100)}%), caminhada e baldeações. Alternativas sem custo completo ficam ao final.</p>}
      {res.sorting.cheapestDependsOnEstimates && <div className="alert info small">A opção mais barata depende de valores estimados. Confira a faixa e o método antes de decidir.</div>}
      {alts.length === 0 && <div className="empty">Nenhuma alternativa disponível para este pedido. Veja abaixo o motivo por modalidade.</div>}
      {alts.map((a) => <AltCard key={a.id} a={a} selected={a.id === sel} onSelect={() => setSel(a.id)} rank={a.id === cheapest ? 'Menor custo' : a.id === fastest ? 'Mais rápido' : undefined} />)}
      {missing.length > 0 && (
        <details className="card" style={{ marginTop: 12 }}>
          <summary className="small"><strong>Modalidades sem resultado ou sem preço ({missing.length})</strong></summary>
          <ul className="mode-status">{missing.map((m) => <li key={m.mode}><strong>{MODE_LABEL[m.mode] ?? m.mode}</strong>: {m.status === 'NO_PRICE' ? <StatusBadge status="UNAVAILABLE" /> : null} {m.message}</li>)}</ul>
        </details>
      )}
      <p className="small muted" style={{ marginTop: 10 }}>{res.privacy}</p>
    </div>
  );
}
