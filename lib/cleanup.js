'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { run } = require('./run');
const { readMem, MY_UID } = require('./system');
const { parseSize } = require('./docker');

const HOME = os.homedir();
const TMP_DIRS = ['/tmp', '/var/tmp'];
const TMP_MIN_AGE_MIN = 24 * 60; // só arquivos sem modificação há mais de 24h
const SWAP_MARGIN = 1.5 * 1024 ** 3;

// Coisas em /tmp que sessões ativas usam: nunca mexer.
const TMP_SKIP = [
  '-path', '/tmp/claude-*', '-o', '-path', '/tmp/.X11-unix', '-o', '-path', '/tmp/.ICE-unix',
  '-o', '-path', '/tmp/.XIM-unix', '-o', '-path', '/tmp/.font-unix', '-o', '-path', '/tmp/.Test-unix',
  '-o', '-name', 'systemd-private-*', '-o', '-name', 'snap-private-tmp', '-o', '-name', 'tmux-*',
  '-o', '-name', 'ssh-*', '-o', '-name', '.X*-lock', '-o', '-name', 'vscode-*', '-o', '-name', 'pulse-*',
];

function findArgs(type, extra) {
  return [...TMP_DIRS, '-xdev', '-mindepth', '1', '(', ...TMP_SKIP, ')', '-prune', '-o',
    '-user', String(MY_UID), '-type', type, '-mmin', `+${TMP_MIN_AGE_MIN}`, ...extra];
}

async function openFiles() {
  const open = new Set();
  const pids = (await fs.readdir('/proc')).filter((e) => /^\d+$/.test(e));
  await Promise.all(pids.map(async (pid) => {
    try {
      const fds = await fs.readdir(`/proc/${pid}/fd`);
      await Promise.all(fds.map(async (fd) => {
        try { open.add(await fs.readlink(`/proc/${pid}/fd/${fd}`)); } catch { /* fd fechou */ }
      }));
    } catch { /* sem permissão ou processo terminou */ }
  }));
  return open;
}

async function tmpFiles() {
  const r = await run('find', findArgs('f', ['-printf', '%s\t%p\\0']), { timeout: 60_000 });
  const open = await openFiles();
  return r.stdout.split('\0').filter(Boolean).map((line) => {
    const tab = line.indexOf('\t');
    return { size: Number(line.slice(0, tab)), path: line.slice(tab + 1) };
  }).filter((f) => !open.has(f.path));
}

async function dirSize(dir) {
  const r = await run('du', ['-sb', dir], { timeout: 60_000 });
  return parseInt(r.stdout, 10) || 0;
}

async function dockerReclaimable() {
  // `docker system df` mede volumes e demora; `buildx du` responde na hora.
  const r = await run('docker', ['buildx', 'du'], { timeout: 20_000 });
  const m = /^Reclaimable:\s*(\S+)/m.exec(r.stdout);
  const build = m ? parseSize(m[1]) : 0;
  const img = await run('docker', ['images', '-f', 'dangling=true', '--format', '{{.Size}}'], { timeout: 20_000 });
  const dangling = img.stdout.split('\n').filter(Boolean).reduce((a, s) => a + parseSize(s), 0);
  return { ok: r.code === 0, size: build + dangling };
}

async function preview() {
  const [mem, tmp, thumbs, trash, docker] = await Promise.all([
    readMem(),
    tmpFiles().catch(() => []),
    dirSize(path.join(HOME, '.cache/thumbnails')),
    dirSize(path.join(HOME, '.local/share/Trash')),
    dockerReclaimable().catch(() => ({ ok: false, size: 0 })),
  ]);
  const swapFits = mem.swapUsed > 0 && mem.available > mem.swapUsed + SWAP_MARGIN;
  return {
    mem,
    items: [
      {
        id: 'pagecache', kind: 'ram', needsRoot: true, default: true, size: mem.cache,
        label: 'Cache de páginas do kernel',
        description: 'Descarta o cache de disco em RAM (sync + drop_caches). Não fecha nada; o sistema recria o cache conforme lê arquivos.',
        available: true,
      },
      {
        id: 'swap', kind: 'ram', needsRoot: true, default: swapFits, size: mem.swapUsed,
        label: 'Esvaziar swap',
        description: 'Traz de volta pra RAM o que foi pro swap (swapoff/swapon). Deixa o sistema mais responsivo depois de um pico. Pode levar alguns segundos.',
        available: swapFits,
        reason: mem.swapUsed === 0 ? 'Swap já está vazio' : (swapFits ? null : 'RAM livre insuficiente pra receber o conteúdo do swap'),
      },
      {
        id: 'tmp', kind: 'disk', needsRoot: false, default: true, size: tmp.reduce((a, f) => a + f.size, 0),
        count: tmp.length,
        label: 'Arquivos temporários antigos',
        description: 'Seus arquivos em /tmp e /var/tmp sem modificação há mais de 24h e que nenhum programa está usando.',
        available: tmp.length > 0,
        reason: tmp.length ? null : 'Nada antigo pra apagar',
      },
      {
        id: 'thumbnails', kind: 'disk', needsRoot: false, default: true, size: thumbs,
        label: 'Cache de miniaturas',
        description: '~/.cache/thumbnails — o gerenciador de arquivos recria quando precisar.',
        available: thumbs > 0,
      },
      {
        id: 'docker', kind: 'disk', needsRoot: false, default: false, size: docker.size,
        label: 'Docker: cache de build e imagens órfãs',
        description: 'docker builder prune + docker image prune (só imagens <none>). Não remove containers nem volumes. O próximo build pode ficar mais lento.',
        available: docker.ok && docker.size > 0,
        reason: docker.ok ? (docker.size ? null : 'Nada a liberar') : 'Docker indisponível',
      },
      {
        id: 'trash', kind: 'disk', needsRoot: false, default: false, size: trash,
        label: 'Esvaziar lixeira',
        description: '~/.local/share/Trash — apaga de vez o que está na lixeira.',
        available: trash > 0,
      },
    ],
  };
}

async function runAsRoot(script) {
  // Tenta sudo sem senha; senão pede a senha numa janela do sistema (polkit).
  const sudo = await run('sudo', ['-n', '/bin/sh', '-c', script], { timeout: 300_000 });
  if (sudo.code === 0) return { ok: true, via: 'sudo' };
  const pk = await run('pkexec', ['/bin/sh', '-c', script], { timeout: 300_000 });
  if (pk.code === 0) return { ok: true, via: 'pkexec' };
  const cancelled = pk.code === 126 || pk.code === 127;
  return { ok: false, error: cancelled ? 'Autorização cancelada ou negada' : (pk.stderr.trim() || 'Falha ao executar como root') };
}

async function removeDirContents(dir) {
  let entries;
  try { entries = await fs.readdir(dir); } catch { return; }
  await Promise.all(entries.map((e) => fs.rm(path.join(dir, e), { recursive: true, force: true }).catch(() => {})));
}

async function execute(ids) {
  const wanted = new Set(Array.isArray(ids) ? ids : []);
  const before = await readMem();
  const results = [];

  // Tudo que precisa de root vai num único comando, pra pedir a senha uma vez só.
  const rootSteps = [];
  if (wanted.has('pagecache')) rootSteps.push({ id: 'pagecache', cmd: 'sync && echo 3 > /proc/sys/vm/drop_caches' });
  if (wanted.has('swap')) {
    if (before.swapUsed > 0 && before.available > before.swapUsed + SWAP_MARGIN) {
      rootSteps.push({ id: 'swap', cmd: 'swapoff -a && swapon -a' });
    } else {
      results.push({ id: 'swap', ok: false, error: before.swapUsed ? 'RAM livre insuficiente' : 'Swap já vazio' });
    }
  }
  if (rootSteps.length) {
    const r = await runAsRoot(rootSteps.map((s) => s.cmd).join(' ; '));
    for (const s of rootSteps) results.push({ id: s.id, ok: r.ok, error: r.error, via: r.via });
  }

  if (wanted.has('tmp')) {
    const files = await tmpFiles();
    let freed = 0; let removed = 0; let failed = 0;
    for (const f of files) {
      try { await fs.unlink(f.path); freed += f.size; removed += 1; } catch { failed += 1; }
    }
    // Pastas que ficaram vazias.
    const dirs = await run('find', findArgs('d', ['-empty', '-print0']), { timeout: 60_000 });
    for (const d of dirs.stdout.split('\0').filter(Boolean).reverse()) await fs.rmdir(d).catch(() => {});
    results.push({ id: 'tmp', ok: true, freed, detail: `${removed} arquivos apagados${failed ? `, ${failed} ignorados` : ''}` });
  }

  if (wanted.has('thumbnails')) {
    const dir = path.join(HOME, '.cache/thumbnails');
    const size = await dirSize(dir);
    await removeDirContents(dir);
    results.push({ id: 'thumbnails', ok: true, freed: size });
  }

  if (wanted.has('trash')) {
    const dir = path.join(HOME, '.local/share/Trash');
    const size = await dirSize(dir);
    await removeDirContents(path.join(dir, 'files'));
    await removeDirContents(path.join(dir, 'info'));
    await removeDirContents(path.join(dir, 'expunged'));
    results.push({ id: 'trash', ok: true, freed: size });
  }

  if (wanted.has('docker')) {
    const { size } = await dockerReclaimable();
    const a = await run('docker', ['builder', 'prune', '-f'], { timeout: 300_000 });
    const b = await run('docker', ['image', 'prune', '-f'], { timeout: 300_000 });
    const ok = a.code === 0 && b.code === 0;
    results.push({ id: 'docker', ok, freed: ok ? size : 0, error: ok ? null : (a.stderr || b.stderr).trim() });
  }

  const after = await readMem();
  return { results, before, after };
}

module.exports = { preview, execute };
