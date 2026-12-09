'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');

const CLK_TCK = 100;
const PAGE = 4096;
const MY_UID = process.getuid();

// Processos que derrubam a sessão gráfica ou o sistema se forem encerrados.
const PROTECTED = new Set([
  'systemd', 'init', 'gnome-shell', 'Xorg', 'Xwayland', 'gnome-session-b', 'gnome-session-binary',
  'dbus-daemon', 'dbus-broker', 'pipewire', 'wireplumber', 'pulseaudio', 'gdm', 'gdm-wayland-ses',
  'gdm-x-session', 'mutter', 'kwin_wayland', 'kwin_x11', 'plasmashell', 'sddm', 'lightdm',
  'dockerd', 'containerd', 'containerd-shim', 'containerd-shim-runc-v2', 'sshd', 'NetworkManager',
  'polkitd', 'gnome-keyring-d', 'at-spi-bus-laun', 'at-spi2-registr', 'xdg-desktop-por',
  'xdg-document-po', 'xdg-permission-', 'gvfsd', 'ibus-daemon', 'gsd-xsettings',
]);

const FRIENDLY = {
  chrome: 'Google Chrome', chromium: 'Chromium', 'chromium-browse': 'Chromium', firefox: 'Firefox',
  'firefox-bin': 'Firefox', Isolated: 'Firefox', 'Web Content': 'Firefox', WebExtensions: 'Firefox',
  code: 'VS Code', 'code-insiders': 'VS Code Insiders', cursor: 'Cursor', slack: 'Slack',
  'teams-for-linux': 'Microsoft Teams', teams: 'Microsoft Teams', spotify: 'Spotify', discord: 'Discord',
  Discord: 'Discord', node: 'Node.js', python3: 'Python', python: 'Python', java: 'Java', php: 'PHP',
  'php-fpm': 'PHP-FPM', postgres: 'PostgreSQL', mysqld: 'MySQL', mariadbd: 'MariaDB', mongod: 'MongoDB',
  'redis-server': 'Redis', nautilus: 'Arquivos (Nautilus)', 'gnome-shell': 'GNOME Shell',
  'gnome-terminal-': 'Terminal', 'gnome-software': 'GNOME Software', claude: 'Claude Code',
  dockerd: 'Docker (daemon)', containerd: 'containerd', zsh: 'zsh', bash: 'bash', snapd: 'snapd',
  evolution: 'Evolution', thunderbird: 'Thunderbird', dbeaver: 'DBeaver', postman: 'Postman',
  Postman: 'Postman', msedge: 'Microsoft Edge', brave: 'Brave', TaniumCX: 'Tanium (TI)',
  wdavdaemon: 'Microsoft Defender', obsidian: 'Obsidian', 'insomnia': 'Insomnia', esbuild: 'esbuild', 'tsserver': 'TS Server',
};

let prevCpu = new Map(); // pid -> ticks
let prevSampleAt = 0;
let prevTotal = null;
let containerNames = new Map(); // id completo -> nome

function setContainerNames(list) {
  containerNames = new Map(list.map((c) => [c.id, c.name]));
}

async function readMem() {
  const txt = await fs.readFile('/proc/meminfo', 'utf8');
  const m = {};
  for (const line of txt.split('\n')) {
    const [k, v] = line.split(':');
    if (v) m[k.trim()] = parseInt(v, 10) * 1024;
  }
  const total = m.MemTotal;
  const available = m.MemAvailable;
  const cache = (m.Cached || 0) + (m.Buffers || 0) + (m.SReclaimable || 0) - (m.Shmem || 0);
  return {
    total,
    available,
    used: total - available,
    free: m.MemFree,
    cache: Math.max(0, cache),
    shmem: m.Shmem || 0,
    swapTotal: m.SwapTotal || 0,
    swapUsed: (m.SwapTotal || 0) - (m.SwapFree || 0),
  };
}

async function readCpuTotal() {
  const txt = await fs.readFile('/proc/stat', 'utf8');
  const parts = txt.split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
  const idle = parts[3] + (parts[4] || 0);
  const total = parts.reduce((a, b) => a + b, 0);
  let usage = null;
  if (prevTotal) {
    const dt = total - prevTotal.total;
    usage = dt > 0 ? Math.round((1 - (idle - prevTotal.idle) / dt) * 1000) / 10 : 0;
  }
  prevTotal = { total, idle };
  return usage;
}

async function readProc(pid) {
  try {
    const [stat, st, cmdline, cgroup] = await Promise.all([
      fs.readFile(`/proc/${pid}/stat`, 'utf8'),
      fs.stat(`/proc/${pid}`),
      fs.readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => ''),
      fs.readFile(`/proc/${pid}/cgroup`, 'utf8').catch(() => ''),
    ]);
    const open = stat.indexOf('(');
    const close = stat.lastIndexOf(')');
    const comm = stat.slice(open + 1, close);
    const f = stat.slice(close + 2).split(' ');
    const ppid = Number(f[1]);
    if (pid === 2 || ppid === 2) return null; // threads do kernel
    const rss = Number(f[21]) * PAGE;
    if (!rss) return null;
    const dockerMatch = /docker[-/]([0-9a-f]{64})/.exec(cgroup);
    return {
      pid,
      ppid,
      comm,
      uid: st.uid,
      ticks: Number(f[11]) + Number(f[12]),
      rss,
      cmd: cmdline.replace(/\0+$/, '').replace(/\0/g, ' ').slice(0, 400) || `[${comm}]`,
      containerId: dockerMatch ? dockerMatch[1] : null,
    };
  } catch {
    return null; // processo terminou durante a leitura
  }
}

async function readPss(pid) {
  try {
    const txt = await fs.readFile(`/proc/${pid}/smaps_rollup`, 'utf8');
    const m = /^Pss:\s+(\d+)/m.exec(txt);
    return m ? parseInt(m[1], 10) * 1024 : null;
  } catch {
    return null;
  }
}

function appKey(p) {
  if (p.containerId) {
    const name = containerNames.get(p.containerId) || p.containerId.slice(0, 12);
    return { key: `docker:${name}`, label: `Container ${name}`, kind: 'container', containerId: p.containerId };
  }
  // Snaps e AppImages costumam ter o nome no caminho do executável.
  let base = p.comm.replace(/\[.*\]$/, '');
  const exe = p.cmd.split(' ')[0];
  const snap = /\/snap\/([^/]+)\//.exec(exe);
  if (snap && !FRIENDLY[base]) base = snap[1];
  return { key: `app:${FRIENDLY[base] || base}`, label: FRIENDLY[base] || base, kind: 'app' };
}

async function listProcesses() {
  const now = Date.now();
  const elapsed = prevSampleAt ? (now - prevSampleAt) / 1000 : 0;
  const entries = await fs.readdir('/proc');
  const pids = entries.filter((e) => /^\d+$/.test(e)).map(Number);
  const procs = (await Promise.all(pids.map(readProc))).filter(Boolean);

  const nextCpu = new Map();
  for (const p of procs) {
    nextCpu.set(p.pid, p.ticks);
    const before = prevCpu.get(p.pid);
    p.cpu = elapsed && before != null ? Math.max(0, ((p.ticks - before) / CLK_TCK / elapsed) * 100) : 0;
  }
  prevCpu = nextCpu;
  prevSampleAt = now;

  // PSS divide a memória compartilhada entre os processos (ex.: abas do Chrome), então a soma não infla.
  const mine = procs.filter((p) => p.uid === MY_UID && p.rss > 8 * 1024 * 1024).sort((a, b) => b.rss - a.rss).slice(0, 250);
  await Promise.all(mine.map(async (p) => { p.pss = await readPss(p.pid); }));

  const self = process.pid;
  const groups = new Map();
  for (const p of procs) {
    const mem = p.pss ?? p.rss;
    const { key, label, kind, containerId } = appKey(p);
    const isProtected = PROTECTED.has(p.comm) || p.pid === 1 || p.pid === self || p.pid === process.ppid;
    const owned = p.uid === MY_UID;
    let g = groups.get(key);
    if (!g) {
      g = { key, label, kind, containerId: containerId || null, mem: 0, cpu: 0, count: 0, protected: false, foreign: false, processes: [] };
      groups.set(key, g);
    }
    g.mem += mem;
    g.cpu += p.cpu;
    g.count += 1;
    if (isProtected) g.protected = true;
    if (!owned) g.foreign = true;
    g.processes.push({
      pid: p.pid,
      comm: p.comm,
      cmd: p.cmd,
      mem,
      memExact: p.pss != null,
      cpu: Math.round(p.cpu * 10) / 10,
      protected: isProtected,
      killable: owned && !isProtected,
      self: p.pid === self,
    });
  }

  const list = [...groups.values()].map((g) => {
    g.processes.sort((a, b) => b.mem - a.mem);
    g.cpu = Math.round(g.cpu * 10) / 10;
    g.killable = g.processes.some((p) => p.killable);
    return g;
  });
  list.sort((a, b) => b.mem - a.mem);
  return list.slice(0, 40);
}

async function systemSnapshot() {
  const [mem, cpu, apps] = await Promise.all([readMem(), readCpuTotal(), listProcesses()]);
  return {
    mem,
    cpu: { usage: cpu, cores: os.cpus().length, load: os.loadavg().map((n) => Math.round(n * 100) / 100) },
    uptime: os.uptime(),
    hostname: os.hostname(),
    apps,
  };
}

async function killProcesses(pids, signal) {
  if (!['SIGTERM', 'SIGKILL'].includes(signal)) throw new Error('Sinal inválido');
  if (!Array.isArray(pids) || !pids.length || pids.length > 500) throw new Error('Lista de PIDs inválida');
  const results = [];
  for (const raw of pids) {
    const pid = Number(raw);
    if (!Number.isInteger(pid) || pid <= 1) { results.push({ pid: raw, ok: false, error: 'PID inválido' }); continue; }
    const p = await readProc(pid);
    if (!p) { results.push({ pid, ok: true, error: 'já encerrado' }); continue; }
    if (p.uid !== MY_UID) { results.push({ pid, ok: false, error: 'pertence a outro usuário' }); continue; }
    if (PROTECTED.has(p.comm) || pid === process.pid || pid === process.ppid) {
      results.push({ pid, ok: false, error: 'processo protegido' });
      continue;
    }
    try {
      process.kill(pid, signal);
      results.push({ pid, ok: true });
    } catch (e) {
      results.push({ pid, ok: false, error: e.code === 'ESRCH' ? 'já encerrado' : e.message });
    }
  }
  return results;
}

module.exports = { systemSnapshot, readMem, killProcesses, setContainerNames, MY_UID };
