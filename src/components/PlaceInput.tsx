import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../lib/api';
import { local } from '../lib/local';
import type { Place } from '../lib/types';

interface Suggestion { label: string; detail?: string; lat: number; lon: number; source?: string }
interface Props { label: string; value: Place | null; onChange: (p: Place | null) => void; onPickOnMap?: () => void; picking?: boolean; allowGeolocation?: boolean; focus?: Place | null }

/** Campo de lugar: busca (catálogo local + geocodificador quando disponível), endereços salvos, localização atual opcional e seleção no mapa. */
export default function PlaceInput({ label, value, onChange, onPickOnMap, picking, allowGeolocation, focus }: Props) {
  const id = useId();
  const [text, setText] = useState(value?.label ?? '');
  const [items, setItems] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const ctl = useRef<AbortController | undefined>(undefined);

  useEffect(() => { setText(value?.label ?? (value ? `${value.lat.toFixed(5)}, ${value.lon.toFixed(5)}` : '')); }, [value]);

  async function search(t: string) {
    ctl.current?.abort();
    const saved = (await local.all<{ id: string; name: string; lat: number; lon: number }>('places').catch(() => []))
      .filter((p) => p.name.toLowerCase().includes(t.toLowerCase())).map((p) => ({ label: p.name, detail: 'Endereço salvo neste dispositivo', lat: p.lat, lon: p.lon }));
    if (t.trim().length < 3) { setItems(saved); setNote(null); return; }
    const c = new AbortController();
    ctl.current = c;
    setBusy(true);
    try {
      const qs = new URLSearchParams({ q: t });
      if (focus) { qs.set('lat', String(focus.lat)); qs.set('lon', String(focus.lon)); }
      const r = await api.get<{ items: Suggestion[]; note?: string | null }>('/geocode/search?' + qs, c.signal);
      setItems([...saved, ...r.items]);
      setNote(r.note ?? null);
    } catch (e: any) {
      if (e?.name !== 'AbortError') { setItems(saved); setNote(e?.message ?? 'Busca indisponível.'); }
    } finally { setBusy(false); }
  }

  function choose(s: Suggestion) {
    onChange({ lat: s.lat, lon: s.lon, label: s.label });
    setOpen(false);
    setActive(-1);
  }

  function locate() {
    if (!navigator.geolocation) { setNote('Seu navegador não oferece localização.'); return; }
    setBusy(true);
    navigator.geolocation.getCurrentPosition(
      (p) => { setBusy(false); onChange({ lat: p.coords.latitude, lon: p.coords.longitude, label: 'Minha localização' }); },
      () => { setBusy(false); setNote('Não foi possível obter sua localização (permissão negada ou indisponível).'); },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
    );
  }

  return (
    <div className="field" style={{ position: 'relative' }}>
      <label htmlFor={id}>{label}</label>
      <div className="row" style={{ flexWrap: 'nowrap' }}>
        <input id={id} role="combobox" aria-expanded={open && items.length > 0} aria-controls={id + '-list'} aria-autocomplete="list" autoComplete="off"
          placeholder="Endereço, ponto de ônibus, estação ou lugar" value={text}
          onChange={(e) => { setText(e.target.value); setOpen(true); window.clearTimeout(timer.current); const v = e.target.value; timer.current = window.setTimeout(() => search(v), 300); if (!v) onChange(null); }}
          onFocus={() => { setOpen(true); if (!items.length) search(text); }}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(items.length - 1, a + 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
            else if (e.key === 'Enter' && active >= 0 && items[active]) { e.preventDefault(); choose(items[active]); }
            else if (e.key === 'Escape') setOpen(false);
          }} />
        {busy && <span className="spinner" aria-label="Buscando" />}
      </div>
      {open && items.length > 0 && (
        <ul className="suggest" id={id + '-list'} role="listbox">
          {items.map((s, i) => (
            <li key={i} role="option" aria-selected={i === active} onMouseDown={(e) => { e.preventDefault(); choose(s); }}>
              <div>{s.label}</div>{s.detail && <div className="small muted">{s.detail}{s.source ? ` · ${s.source}` : ''}</div>}
            </li>
          ))}
        </ul>
      )}
      <div className="row" style={{ marginTop: 6 }}>
        {onPickOnMap && <button type="button" className={`btn small ${picking ? 'primary' : ''}`} onClick={onPickOnMap} aria-pressed={picking}>{picking ? 'Toque no mapa…' : 'Escolher no mapa'}</button>}
        {allowGeolocation && <button type="button" className="btn small" onClick={locate}>Usar minha localização</button>}
      </div>
      {note && <div className="hint">{note}</div>}
    </div>
  );
}
