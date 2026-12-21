import { waitUntil } from '@vercel/functions';
import { flushUsage, handle } from '../server/app.js';

/**
 * Função única da API (Vercel Functions, runtime Node.js). O vercel.json reescreve /api/v1/* para cá com ?path=.
 * Os dados de roteamento (grafo de caminhada e rede GTFS) são incluídos no pacote da função e ficam em memória na instância.
 */
export default {
  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    let path = url.searchParams.get('path') ?? url.pathname.replace(/^\/api\/v1/, '').replace(/^\/api\/handler/, '');
    url.searchParams.delete('path');
    path = '/' + path.replace(/^\/+/, '');
    const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || req.headers.get('x-real-ip') || 'unknown';
    const res = await handle(req, path, ip, url.searchParams);
    waitUntil(flushUsage());
    return res;
  },
};
