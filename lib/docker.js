'use strict';
const path = require('node:path');
const { run } = require('./run');

const UNITS = { b: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4 };

function parseSize(str) {
  const m = /^([\d.]+)\s*([a-z]+)$/i.exec(String(str).trim());
  if (!m) return 0;
  return Math.round(parseFloat(m[1]) * (UNITS[m[2].toLowerCase()] || 1));
}

// docker stats demora ~2s, então roda em segundo plano e guarda o último resultado.
let statsCache = new Map();
let statsTimer = null;
let lastDemand = 0;
let statsRunning = false;

async function refreshStats() {
  if (statsRunning) return;
  statsRunning = true;
  try {
    const { stdout, code } = await run('docker', ['stats', '--no-stream', '--format', '{{json .}}'], { timeout: 20_000 });
    if (code !== 0) return;
    const next = new Map();
    for (const line of stdout.split('\n')) {
      if (!line.trim()) continue;
      try {
        const s = JSON.parse(line);
        const [used, limit] = String(s.MemUsage || '').split('/');
        next.set(s.Name, {
          memUsed: parseSize(used),
          memLimit: parseSize(limit),
          memPerc: parseFloat(s.MemPerc) || 0,
          cpuPerc: parseFloat(s.CPUPerc) || 0,
        });
      } catch { /* linha inválida */ }
    }
    statsCache = next;
  } finally {
    statsRunning = false;
  }
}

function ensureStatsLoop() {
  lastDemand = Date.now();
  if (statsTimer) return;
  refreshStats();
  statsTimer = setInterval(() => {
    // Para de consultar quando ninguém está com o painel aberto.
    if (Date.now() - lastDemand > 30_000) {
      clearInterval(statsTimer);
      statsTimer = null;
      return;
    }
    refreshStats();
  }, 4000);
}

async function dockerAvailable() {
  const { code, stderr } = await run('docker', ['info', '--format', '{{.ServerVersion}}'], { timeout: 8000 });
  return code === 0 ? { ok: true } : { ok: false, error: stderr.trim() || 'Docker indisponível' };
}

async function listContainers() {
  ensureStatsLoop();
  const ids = await run('docker', ['ps', '-aq', '--no-trunc']);
  if (ids.code !== 0) throw new Error(ids.stderr.trim() || 'Falha ao listar containers');
  const list = ids.stdout.split('\n').filter(Boolean);
  if (!list.length) return [];
  const insp = await run('docker', ['inspect', ...list], { timeout: 20_000 });
  if (insp.code !== 0) throw new Error(insp.stderr.trim() || 'Falha no docker inspect');
  const data = JSON.parse(insp.stdout);

  return data.map((c) => {
    const labels = c.Config?.Labels || {};
    const name = String(c.Name || '').replace(/^\//, '');
    const workdir = labels['com.docker.compose.project.working_dir'] || '';
    const project = labels['com.docker.compose.project'] || (workdir ? path.basename(workdir) : '');
    const stats = statsCache.get(name);
    const ports = Object.entries(c.NetworkSettings?.Ports || {})
      .flatMap(([inner, binds]) => (binds || []).map((b) => ({ host: b.HostPort, ip: b.HostIp, inner })))
      .filter((p, i, arr) => arr.findIndex((q) => q.host === p.host) === i);
    return {
      id: c.Id,
      shortId: c.Id.slice(0, 12),
      name,
      image: c.Config?.Image || '',
      service: labels['com.docker.compose.service'] || '',
      project: project || null,
      workdir,
      running: !!c.State?.Running,
      status: c.State?.Status || 'unknown',
      health: c.State?.Health?.Status || null,
      startedAt: c.State?.StartedAt,
      finishedAt: c.State?.FinishedAt,
      memLimitConfigured: c.HostConfig?.Memory || 0,
      ports: ports.map((p) => p.host).filter(Boolean),
      mem: c.State?.Running && stats ? stats : null,
    };
  });
}

async function containerAction(id, action) {
  if (!/^[a-f0-9]{12,64}$/.test(id)) throw new Error('ID de container inválido');
  if (!['start', 'stop', 'restart'].includes(action)) throw new Error('Ação inválida');
  const args = action === 'stop' ? ['stop', '-t', '10', id] : [action, id];
  const r = await run('docker', args, { timeout: 60_000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || `Falha ao executar ${action}`);
  setTimeout(refreshStats, 500);
  return { ok: true };
}

async function projectAction(project, action) {
  if (!['start', 'stop'].includes(action)) throw new Error('Ação inválida');
  const all = await listContainers();
  const targets = all.filter((c) => c.project === project && (action === 'stop' ? c.running : !c.running));
  if (!all.some((c) => c.project === project)) throw new Error('Projeto não encontrado');
  if (!targets.length) return { ok: true, affected: 0 };
  const ids = targets.map((c) => c.id);
  const args = action === 'stop' ? ['stop', '-t', '10', ...ids] : ['start', ...ids];
  const r = await run('docker', args, { timeout: 180_000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || `Falha ao executar ${action}`);
  setTimeout(refreshStats, 500);
  return { ok: true, affected: ids.length };
}

module.exports = { listContainers, containerAction, projectAction, dockerAvailable, parseSize };
