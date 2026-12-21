/** Servidor local da API (mesmo código da função da Vercel). O Vite encaminha /api para cá. */
import { createServer } from 'node:http';
import { flushUsage, handle } from '../server/app.js';
import { runtime } from '../server/routing/runtime.js';

const port = Number(process.env.API_PORT ?? 3001);
runtime();
createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const url = new URL(req.url ?? '/', `http://localhost:${port}`);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const request = new Request(url, { method: req.method, headers: req.headers as Record<string, string>, body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body });
  const path = url.pathname.replace(/^\/api\/v1/, '') || '/';
  const r = await handle(request, path, req.socket.remoteAddress ?? 'local', url.searchParams);
  res.writeHead(r.status, Object.fromEntries(r.headers.entries()));
  res.end(Buffer.from(await r.arrayBuffer()));
  flushUsage();
}).listen(port, () => console.log(`API do MetriCK em http://localhost:${port}/api/v1`));
