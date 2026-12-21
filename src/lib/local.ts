/**
 * Dados locais do visitante (IndexedDB): favoritos, endereços, rotinas, veículos, histórico opcional.
 * Nada disso é enviado ao servidor; o visitante pode apagar tudo em Configurações.
 */
const DB = 'metrick', VERSION = 1;
export const STORES = ['favorites', 'places', 'routines', 'vehicles', 'history', 'snapshots'] as const;
export type StoreName = (typeof STORES)[number];

function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, VERSION);
    r.onupgradeneeded = () => { for (const s of STORES) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s, { keyPath: 'id' }); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function run<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await open();
  return new Promise((res, rej) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    req.onsuccess = () => res(req.result as T);
    req.onerror = () => rej(req.error);
  });
}
export const local = {
  all: <T>(s: StoreName) => run<T[]>(s, 'readonly', (o) => o.getAll()),
  get: <T>(s: StoreName, id: string) => run<T | undefined>(s, 'readonly', (o) => o.get(id)),
  put: <T extends { id: string }>(s: StoreName, v: T) => run<string>(s, 'readwrite', (o) => o.put(v)),
  del: (s: StoreName, id: string) => run<void>(s, 'readwrite', (o) => o.delete(id)),
  clear: (s: StoreName) => run<void>(s, 'readwrite', (o) => o.clear()),
  async clearAll() { for (const s of STORES) await local.clear(s); },
};
export const uid = () => (crypto.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36));

export const prefs = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem('metrick.' + k); return v == null ? d : (JSON.parse(v) as T); } catch { return d; } },
  set(k: string, v: unknown) { localStorage.setItem('metrick.' + k, JSON.stringify(v)); window.dispatchEvent(new CustomEvent('metrick:prefs', { detail: k })); },
};
