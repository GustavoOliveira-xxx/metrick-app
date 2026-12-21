import { api } from './api';
import { local, prefs } from './local';
import type { Notice } from './types';

/**
 * Alertas opcionais para linhas dos trajetos favoritos. Sem servidor de push: a verificação ocorre quando o MetriCK é aberto
 * (ou volta ao primeiro plano), com consentimento explícito e permissão do navegador. Nada é enviado ao servidor além da consulta pública de avisos.
 */
export async function checkFavoriteAlerts() {
  if (!prefs.get('notifications', false) || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  const favs = await local.all<{ name: string; routeIds?: string[] }>('favorites').catch(() => []);
  const routes = new Set(favs.flatMap((f) => f.routeIds ?? []));
  if (!routes.size) return;
  const notices = await api.get<Notice[]>('/public-notices').catch(() => [] as Notice[]);
  const seen = new Set(prefs.get<number[]>('notifiedNotices', []));
  for (const n of notices) {
    if (seen.has(n.id) || !n.routeExternalIds.some((r) => routes.has(r))) continue;
    const fav = favs.find((f) => f.routeIds?.some((r) => n.routeExternalIds.includes(r)));
    const body = `${fav ? `Afeta "${fav.name}". ` : ''}${n.body}`.slice(0, 180);
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      if (reg) await reg.showNotification(`MetriCK: ${n.title}`, { body, icon: '/icons/icon-192.png', tag: `notice-${n.id}` });
      else new Notification(`MetriCK: ${n.title}`, { body, icon: '/icons/icon-192.png' });
    } catch { /* navegador sem suporte */ }
    seen.add(n.id);
  }
  prefs.set('notifiedNotices', [...seen].slice(-200));
}
