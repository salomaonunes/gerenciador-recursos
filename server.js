'use strict';
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const docker = require('./lib/docker');
const system = require('./lib/system');
const cleanup = require('./lib/cleanup');
const shortcut = require('./lib/shortcut');

const PORT = Number(process.env.PORT) || 4782;
const HOST = '127.0.0.1'; // só acessível desta máquina: o painel encerra processos.
const PUBLIC = path.join(__dirname, 'public');
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 100_000) throw new Error('Corpo grande demais');
  }
  return data ? JSON.parse(data) : {};
}

async function serveStatic(req, res) {
  const url = new URL(req.url, 'http://x');
  const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) return send(res, 404, { error: 'Não encontrado' });
  try {
    const content = await fs.readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(content);
  } catch {
    send(res, 404, { error: 'Não encontrado' });
  }
}

const routes = [
  ['GET', /^\/api\/containers$/, async () => {
    const avail = await docker.dockerAvailable();
    if (!avail.ok) return { available: false, error: avail.error, containers: [] };
    const containers = await docker.listContainers();
    system.setContainerNames(containers);
    return { available: true, containers };
  }],
  ['POST', /^\/api\/containers\/([a-f0-9]+)\/(start|stop|restart)$/, (m) => docker.containerAction(m[1], m[2])],
  ['POST', /^\/api\/projects\/([^/]+)\/(start|stop)$/, (m) => docker.projectAction(decodeURIComponent(m[1]), m[2])],
  ['GET', /^\/api\/system$/, () => system.systemSnapshot()],
  ['POST', /^\/api\/processes\/kill$/, async (m, body) => ({ results: await system.killProcesses(body.pids, body.signal || 'SIGTERM') })],
  ['GET', /^\/api\/cleanup$/, () => cleanup.preview()],
  ['POST', /^\/api\/cleanup$/, (m, body) => cleanup.execute(body.items)],
  ['GET', /^\/api\/shortcut$/, () => shortcut.status()],
  ['POST', /^\/api\/shortcut$/, () => shortcut.install()],
  ['DELETE', /^\/api\/shortcut$/, () => shortcut.remove()],
];

const server = http.createServer(async (req, res) => {
  // Bloqueia DNS rebinding e requisições de outros sites.
  if (!ALLOWED_HOSTS.has(req.headers.host)) return send(res, 403, { error: 'Host não permitido' });
  const url = new URL(req.url, 'http://x');
  if (!url.pathname.startsWith('/api/')) return serveStatic(req, res);
  if (req.method !== 'GET' && req.headers['x-painel'] !== '1') return send(res, 403, { error: 'Cabeçalho ausente' });

  for (const [method, re, handler] of routes) {
    const m = re.exec(url.pathname);
    if (!m || method !== req.method) continue;
    try {
      const body = req.method === 'POST' ? await readBody(req) : {};
      return send(res, 200, await handler(m, body));
    } catch (e) {
      return send(res, 400, { error: e.message || String(e) });
    }
  }
  send(res, 404, { error: 'Rota não encontrada' });
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`A porta ${PORT} já está em uso. Rode com PORT=outra npm start, ou o painel já está aberto em http://localhost:${PORT}`);
  else console.error(e);
  process.exit(1);
});

server.listen(PORT, HOST, () => console.log(`Gerenciador de recursos em http://localhost:${PORT}`));
