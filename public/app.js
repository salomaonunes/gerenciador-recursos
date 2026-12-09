'use strict';

const state = {
  containers: [],
  dockerOk: true,
  dockerError: '',
  system: null,
  openProjects: new Set(JSON.parse(localStorageGet('openProjects') || '[]')),
  openApps: new Set(),
  pending: new Set(), // chaves 'c:<id>' e 'p:<projeto>' em andamento
  search: '',
  onlyRunning: localStorageGet('onlyRunning') === '1',
};

const $ = (sel) => document.querySelector(sel);

function localStorageGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function localStorageSet(k, v) { try { localStorage.setItem(k, v); } catch { /* sem storage */ } }

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtBytes(n, digits) {
  if (!n || n < 0) return '0 MB';
  const gb = n / 1024 ** 3;
  if (gb >= 1) return `${gb.toLocaleString('pt-BR', { maximumFractionDigits: digits ?? (gb >= 10 ? 1 : 2) })} GB`;
  const mb = n / 1024 ** 2;
  return `${mb.toLocaleString('pt-BR', { maximumFractionDigits: mb >= 10 ? 0 : 1 })} MB`;
}
const pct = (a, b) => (b ? (a / b) * 100 : 0);
const fmtPct = (n) => `${n.toLocaleString('pt-BR', { maximumFractionDigits: n >= 10 ? 0 : 1 })}%`;

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json', 'X-Painel': '1' } : { 'X-Painel': '1' },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erro ${res.status}`);
  return data;
}

function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), type === 'error' ? 7000 : 4000);
}

/* ---------------- Modal ---------------- */
let modalResolve = null;
function openModal({ title, body, actions }) {
  $('#modal-title').textContent = title;
  $('#modal-body').innerHTML = body;
  const box = $('#modal-actions');
  box.innerHTML = '';
  return new Promise((resolve) => {
    modalResolve = resolve;
    for (const a of actions) {
      const b = document.createElement('button');
      b.className = `btn ${a.cls || ''}`;
      b.textContent = a.label;
      b.onclick = () => (a.onClick ? a.onClick(b) : closeModal(a.value));
      box.appendChild(b);
    }
    $('#modal').hidden = false;
    (box.querySelector('.primary, .solid') || box.lastChild)?.focus();
  });
}
function closeModal(value) {
  $('#modal').hidden = true;
  if (modalResolve) { modalResolve(value); modalResolve = null; }
}
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal' && !$('#modal').dataset.busy) closeModal(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#modal').hidden && !$('#modal').dataset.busy) closeModal(false); });

/* ---------------- Visão geral ---------------- */
function renderOverview() {
  const s = state.system;
  if (!s) return;
  const m = s.mem;
  const availPct = pct(m.available, m.total);
  const critical = availPct < 12;
  const free = m.free;
  const cacheShown = Math.max(0, m.available - free);
  const swapPct = pct(m.swapUsed, m.swapTotal);
  const cpu = s.cpu.usage ?? 0;
  $('#host').textContent = `${s.hostname} · ${s.cpu.cores} núcleos · ligado há ${fmtUptime(s.uptime)}`;

  $('#overview').innerHTML = `
    <div class="card ${critical ? 'alert' : ''}">
      <div class="label">Memória RAM</div>
      <div class="big">${fmtBytes(m.used)} <small>de ${fmtBytes(m.total, 0)} em uso · ${fmtBytes(m.available)} disponível</small></div>
      <div class="stackbar" title="Em uso / cache / livre">
        <span style="width:${pct(m.used, m.total)}%;background:var(--bar-apps)"></span>
        <span style="width:${pct(cacheShown, m.total)}%;background:var(--bar-cache)"></span>
      </div>
      <div class="legend">
        <span><i style="background:var(--bar-apps)"></i>Em uso <b>${fmtPct(pct(m.used, m.total))}</b></span>
        <span><i style="background:var(--bar-cache)"></i>Cache (liberável) <b>${fmtBytes(cacheShown)}</b></span>
        <span><i style="background:var(--track)"></i>Livre <b>${fmtBytes(free)}</b></span>
      </div>
      ${critical ? '<div class="hint">Pouca memória disponível. Feche algo da lista "Quem mais está pesando" para evitar travamento.</div>' : ''}
    </div>
    <div class="card ${swapPct > 90 && availPct < 25 ? 'alert' : ''}">
      <div class="label">Swap</div>
      <div class="big">${fmtPct(swapPct)} <small>${fmtBytes(m.swapUsed)} de ${fmtBytes(m.swapTotal)}</small></div>
      <div class="stackbar"><span style="width:${swapPct}%;background:var(--bar-swap)"></span></div>
      <div class="legend">${swapPct > 80 ? 'Swap quase cheio: o sistema fica lento. Use "Liberar memória".' : 'Memória em disco usada quando a RAM aperta.'}</div>
    </div>
    <div class="card">
      <div class="label">CPU</div>
      <div class="big">${fmtPct(cpu)} <small>carga ${s.cpu.load[0].toLocaleString('pt-BR')}</small></div>
      <div class="stackbar"><span style="width:${cpu}%;background:${cpu > 85 ? 'var(--danger)' : cpu > 60 ? 'var(--warn)' : 'var(--ok)'}"></span></div>
      <div class="legend">Médias 1/5/15 min: <b>${s.cpu.load.map((n) => n.toLocaleString('pt-BR')).join(' · ')}</b></div>
    </div>`;
}

function fmtUptime(sec) {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}min` : `${m}min`;
}

/* ---------------- Projetos e containers ---------------- */
function groupProjects() {
  const map = new Map();
  for (const c of state.containers) {
    const key = c.project || '';
    if (!map.has(key)) map.set(key, { name: c.project, workdir: c.workdir, containers: [] });
    map.get(key).containers.push(c);
  }
  const list = [...map.values()].map((p) => {
    p.running = p.containers.filter((c) => c.running).length;
    p.total = p.containers.length;
    p.mem = p.containers.reduce((a, c) => a + (c.mem?.memUsed || 0), 0);
    p.cpu = p.containers.reduce((a, c) => a + (c.mem?.cpuPerc || 0), 0);
    // Ordem estável (não muda com a memória) pra ninguém clicar no switch errado.
    p.containers.sort((a, b) => (b.running - a.running) || a.name.localeCompare(b.name));
    return p;
  });
  list.sort((a, b) => (!!b.running - !!a.running) || (!a.name - !b.name) || String(a.name).localeCompare(String(b.name)));
  return list;
}

function switchHtml({ checked, pending, partial, action, key, label }) {
  return `<label class="switch ${pending ? 'pending' : ''} ${partial ? 'partial' : ''}" title="${esc(label)}" onclick="event.stopPropagation()">
    <input type="checkbox" role="switch" aria-label="${esc(label)}" ${checked ? 'checked' : ''} ${pending ? 'disabled' : ''}
      data-action="${action}" data-key="${esc(key)}">
    <span class="track"></span>
  </label>`;
}

function memBar(bytes, max, totalRam) {
  const p = pct(bytes, totalRam);
  const cls = p > 15 ? 'crit' : p > 6 ? 'hot' : '';
  return `<div class="minibar"><span class="${cls}" style="width:${Math.max(bytes ? 2 : 0, pct(bytes, max))}%"></span></div>`;
}

function renderProjects(force) {
  const root = $('#projects');
  if (!canRender('#projects', force)) return;
  delete root.dataset.stale;
  if (!state.dockerOk) {
    root.innerHTML = `<div class="empty">Docker indisponível: ${esc(state.dockerError)}</div>`;
    $('#containers-summary').textContent = '';
    return;
  }
  const totalRam = state.system?.mem.total || 1;
  const q = state.search.trim().toLowerCase();
  let projects = groupProjects();
  const running = state.containers.filter((c) => c.running);
  const runningMem = running.reduce((a, c) => a + (c.mem?.memUsed || 0), 0);
  $('#containers-summary').textContent =
    `${projects.filter((p) => p.running).length} projetos com containers rodando · ${running.length} de ${state.containers.length} containers ligados · ${fmtBytes(runningMem)} de RAM`;

  if (state.onlyRunning) projects = projects.filter((p) => p.running);
  if (q) {
    projects = projects
      .map((p) => (String(p.name || '').toLowerCase().includes(q) ? p : { ...p, filtered: true, containers: p.containers.filter((c) => c.name.toLowerCase().includes(q) || c.image.toLowerCase().includes(q)) }))
      .filter((p) => p.containers.length);
  }
  if (!projects.length) {
    root.innerHTML = `<div class="empty">${state.containers.length ? 'Nada encontrado com esse filtro.' : 'Nenhum container encontrado.'}</div>`;
    return;
  }
  const maxMem = Math.max(1, ...state.containers.map((c) => c.mem?.memUsed || 0));
  const maxProjMem = Math.max(1, ...projects.map((p) => p.mem));

  root.innerHTML = projects.map((p) => {
    const key = p.name || '';
    const open = state.openProjects.has(key) || !!q;
    const allOn = p.running === p.total;
    const dot = p.running ? (allOn ? 'on' : 'partial') : '';
    const pPending = state.pending.has(`p:${key}`);
    return `
    <div class="project ${open ? 'open' : ''}">
      <div class="project-row" data-action="toggle-project" data-key="${esc(key)}">
        <span class="chev">▶</span>
        <div style="min-width:0">
          <div class="pname"><span class="dot ${dot}"></span>${esc(p.name || 'Containers avulsos (sem projeto)')}</div>
          ${p.workdir ? `<div class="pmeta mono" title="${esc(p.workdir)}">${esc(p.workdir)}</div>` : ''}
        </div>
        <div class="count"><b>${p.running}</b> de ${p.total} ligados</div>
        <div class="memcell">${!p.running ? '<span class="muted">—</span>'
          : p.containers.some((c) => c.mem) ? `${fmtBytes(p.mem)}${memBar(p.mem, maxProjMem, totalRam)}` : '<span class="muted">medindo…</span>'}</div>
        <div class="ctr-actions">${p.name ? switchHtml({
          checked: p.running > 0, partial: p.running > 0 && !allOn, pending: pPending,
          action: 'project-switch', key, label: p.running ? `Desligar todos os containers de ${p.name}` : `Ligar todos os containers de ${p.name}`,
        }) : ''}</div>
      </div>
      <div class="containers">
        ${p.containers.map((c) => containerRow(c, maxMem, totalRam, pPending)).join('')}
      </div>
    </div>`;
  }).join('');
}

function containerRow(c, maxMem, totalRam, projectPending) {
  const pending = projectPending || state.pending.has(`c:${c.id}`);
  const health = c.health ? `<span class="badge ${c.health === 'healthy' ? 'ok' : c.health === 'unhealthy' ? 'bad' : 'warn'}">${esc(c.health)}</span>` : '';
  const status = c.running ? '' : `<span class="badge ${c.status === 'exited' ? '' : 'warn'}">${esc(c.status)}</span>`;
  const ports = c.ports.map((p) => `<a href="http://localhost:${esc(p)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">:${esc(p)}</a>`).join(' ');
  const memLimit = c.mem && c.mem.memLimit && c.mem.memLimit < totalRam * 0.95 ? ` / ${fmtBytes(c.mem.memLimit, 1)}` : '';
  return `
  <div class="ctr">
    <span></span>
    <div style="min-width:0">
      <div class="cname">${esc(c.name)} ${health} ${status}</div>
      <div class="cinfo"><span class="mono" title="${esc(c.image)}">${esc(c.image.length > 48 ? `…${c.image.slice(-46)}` : c.image)}</span>${ports ? `<span>${ports}</span>` : ''}</div>
    </div>
    <div class="count">${c.running ? `CPU ${fmtPct(c.mem?.cpuPerc || 0)}` : ''}</div>
    <div class="memcell">${c.running ? (c.mem ? `${fmtBytes(c.mem.memUsed)}${memLimit}${memBar(c.mem.memUsed, maxMem, totalRam)}` : '<span class="muted">medindo…</span>') : '<span class="muted">—</span>'}</div>
    <div class="ctr-actions">
      ${switchHtml({ checked: c.running, pending, action: 'container-switch', key: c.id, label: c.running ? `Desligar ${c.name}` : `Ligar ${c.name}` })}
    </div>
  </div>`;
}

async function containerAction(id, action) {
  const c = state.containers.find((x) => x.id === id);
  state.pending.add(`c:${id}`);
  renderProjects(true);
  try {
    await api(`/api/containers/${id}/${action}`, { method: 'POST' });
    toast(`${c?.name || 'Container'} ${action === 'stop' ? 'desligado' : action === 'start' ? 'ligado' : 'reiniciado'}`);
  } catch (e) {
    toast(`Falha em ${c?.name || id}: ${e.message}`, 'error');
  } finally {
    state.pending.delete(`c:${id}`);
    await loadContainers(true);
  }
}

async function projectAction(name, action) {
  state.pending.add(`p:${name}`);
  renderProjects(true);
  try {
    const r = await api(`/api/projects/${encodeURIComponent(name)}/${action}`, { method: 'POST' });
    toast(`${name}: ${r.affected} container(s) ${action === 'stop' ? 'desligado(s)' : 'ligado(s)'}`);
  } catch (e) {
    toast(`Falha em ${name}: ${e.message}`, 'error');
  } finally {
    state.pending.delete(`p:${name}`);
    await loadContainers(true);
  }
}

/* ---------------- Aplicações ---------------- */
// Redesenhar com o mouse em cima troca os botões no meio do clique; espera ele sair.
function canRender(sel, force) {
  if (force) return true;
  const el = $(sel);
  if (el.matches(':hover')) { el.dataset.stale = '1'; return false; }
  return true;
}

function renderApps(force) {
  const s = state.system;
  if (!s || !canRender('#apps', force)) return;
  delete $('#apps').dataset.stale;
  const total = s.mem.total;
  const max = Math.max(1, ...s.apps.map((a) => a.mem));
  const apps = s.apps.slice(0, 25);
  $('#apps').innerHTML = apps.map((a, i) => {
    const open = state.openApps.has(a.key);
    const share = pct(a.mem, total);
    let actions;
    if (a.kind === 'container' && a.containerId) {
      actions = `<button class="btn sm danger" data-action="stop-container" data-key="${esc(a.containerId)}">Parar container</button>`;
    } else if (a.killable) {
      actions = `<button class="btn sm danger" data-action="kill-app" data-key="${esc(a.key)}" data-signal="SIGTERM">Encerrar</button>
                 <button class="btn sm danger solid" data-action="kill-app" data-key="${esc(a.key)}" data-signal="SIGKILL" title="Mata na hora, sem salvar nada">Forçar</button>`;
    } else {
      actions = `<span class="badge" title="${a.protected ? 'Encerrar isso derruba a sessão ou o sistema' : 'Roda como outro usuário (root/sistema)'}">${a.protected ? 'protegido' : 'sistema'}</span>`;
    }
    return `
    <div class="app ${open ? 'open' : ''}">
      <div class="app-row" data-action="toggle-app" data-key="${esc(a.key)}">
        <span class="chev">▶</span>
        <span class="rank">#${i + 1}</span>
        <div class="aname">${esc(a.label)}<small>${a.count} processo${a.count > 1 ? 's' : ''}</small></div>
        <div class="memcell">${fmtBytes(a.mem)} <span class="muted">· ${fmtPct(share)} da RAM</span>${memBar(a.mem, max, total)}</div>
        <div class="cpu ${a.cpu > 80 ? 'hot' : ''}">CPU ${fmtPct(a.cpu)}</div>
        <div class="app-actions">${actions}</div>
      </div>
      <div class="procs">${open ? a.processes.map((p) => `
        <div class="proc">
          <span class="mono">${p.pid}</span>
          <span class="cmd mono" title="${esc(p.cmd)}">${esc(p.cmd)}</span>
          <span class="num">${fmtBytes(p.mem)}</span>
          <span class="num cpu-col">${fmtPct(p.cpu)}</span>
          <span class="app-actions">${p.killable ? `
            <button class="btn xs danger" data-action="kill-pid" data-pid="${p.pid}" data-signal="SIGTERM">Encerrar</button>
            <button class="btn xs danger solid" data-action="kill-pid" data-pid="${p.pid}" data-signal="SIGKILL">Forçar</button>`
            : `<span class="badge">${p.self ? 'este painel' : p.protected ? 'protegido' : 'sistema'}</span>`}</span>
        </div>`).join('') : ''}
      </div>
    </div>`;
  }).join('');
}

async function killPids(pids, signal, label) {
  const force = signal === 'SIGKILL';
  const ok = await openModal({
    title: `${force ? 'Forçar o encerramento de' : 'Encerrar'} ${label}?`,
    body: `<p>${pids.length > 1
        ? `${pids.length} processos ${force ? 'serão mortos na hora' : 'vão receber o pedido para fechar'}.`
        : `1 processo ${force ? 'será morto na hora' : 'vai receber o pedido para fechar'}.`}</p>
      <p class="note">${force ? 'Qualquer coisa não salva nessa aplicação será perdida.' : 'A aplicação tem a chance de fechar sozinha. Se ela não fechar em alguns segundos, use Forçar.'}</p>`,
    actions: [
      { label: 'Cancelar', cls: 'ghost', value: false },
      { label: force ? 'Forçar agora' : 'Encerrar', cls: force ? 'danger solid' : 'primary', value: true },
    ],
  });
  if (!ok) return;
  try {
    const { results } = await api('/api/processes/kill', { method: 'POST', body: { pids, signal } });
    const failed = results.filter((r) => !r.ok);
    if (failed.length) toast(`${failed.length} processo(s) não puderam ser encerrados: ${failed[0].error}`, 'error');
    else toast(`${label}: sinal enviado`);
    if (!force) {
      setTimeout(async () => {
        await loadSystem(true);
        const alive = new Set(state.system.apps.flatMap((a) => a.processes.map((p) => p.pid)));
        const still = pids.filter((p) => alive.has(p));
        if (still.length) toast(`${label} ainda tem ${still.length} processo(s) rodando. Use "Forçar" se não fechar.`, 'error');
      }, 3500);
    }
  } catch (e) {
    toast(e.message, 'error');
  }
  loadSystem(true);
}

/* ---------------- Limpeza ---------------- */
async function openCleanup() {
  const pending = openModal({
    title: 'Liberar memória',
    body: '<p class="muted"><span class="spinner"></span>Calculando o que dá para liberar…</p>',
    actions: [{ label: 'Cancelar', cls: 'ghost', value: false }],
  });
  let data;
  try {
    data = await api('/api/cleanup');
  } catch (e) {
    $('#modal-body').innerHTML = `<p>Falha ao calcular: ${esc(e.message)}</p>`;
    return;
  }
  if ($('#modal').hidden) return;
  const item = (i) => `
    <label class="clean-item ${i.available ? '' : 'disabled'}">
      <input type="checkbox" name="clean" value="${i.id}" ${i.available && i.default ? 'checked' : ''} ${i.available ? '' : 'disabled'}>
      <div><div class="t">${esc(i.label)}${i.needsRoot ? ' <span class="badge" title="Pede sua senha numa janela do sistema">senha</span>' : ''}</div>
        <div class="d">${esc(i.reason || i.description)}</div></div>
      <div class="s">${i.size ? fmtBytes(i.size) : '—'}</div>
    </label>`;
  $('#modal-body').innerHTML = `
    <div class="clean-group"><h4>Memória RAM</h4>${data.items.filter((i) => i.kind === 'ram').map(item).join('')}</div>
    <div class="clean-group"><h4>Espaço em disco</h4>${data.items.filter((i) => i.kind === 'disk').map(item).join('')}</div>
    <p class="note">O cache não é memória desperdiçada: o Linux o devolve sozinho quando um programa precisa. Limpar ajuda principalmente quando o swap está cheio. Se a máquina está travando, o que resolve é fechar quem está pesando na lista principal.</p>`;
  const box = $('#modal-actions');
  box.innerHTML = '';
  const cancel = Object.assign(document.createElement('button'), { className: 'btn ghost', textContent: 'Cancelar' });
  cancel.onclick = () => closeModal(false);
  const go = Object.assign(document.createElement('button'), { className: 'btn primary', textContent: 'Liberar agora' });
  go.onclick = () => runCleanup(go, cancel);
  box.append(cancel, go);
  go.focus();
  await pending;
}

async function runCleanup(go, cancel) {
  const items = [...document.querySelectorAll('input[name=clean]:checked')].map((i) => i.value);
  if (!items.length) { toast('Selecione pelo menos um item'); return; }
  const needsRoot = items.some((i) => i === 'pagecache' || i === 'swap');
  $('#modal').dataset.busy = '1';
  go.disabled = true; cancel.disabled = true;
  go.innerHTML = `<span class="spinner"></span>${needsRoot ? 'Aguardando senha…' : 'Limpando…'}`;
  const labels = Object.fromEntries([...document.querySelectorAll('.clean-item')].map((el) => [el.querySelector('input').value, el.querySelector('.t').firstChild.textContent]));
  try {
    const r = await api('/api/cleanup', { method: 'POST', body: { items } });
    const gained = r.after.available - r.before.available;
    $('#modal-title').textContent = 'Pronto';
    $('#modal-body').innerHTML = `
      <p>RAM disponível: <b>${fmtBytes(r.before.available)}</b> → <b>${fmtBytes(r.after.available)}</b>
      ${gained > 0 ? `(<b style="color:var(--ok)">+${fmtBytes(gained)}</b>)` : ''}</p>
      <p>Swap em uso: <b>${fmtBytes(r.before.swapUsed)}</b> → <b>${fmtBytes(r.after.swapUsed)}</b></p>
      <div>${r.results.map((x) => `
        <div class="result-row"><span>${x.ok ? '✅' : '⚠️'} ${esc(labels[x.id] || x.id)}</span>
        <span class="muted">${x.ok ? esc(x.detail || (x.freed ? `${fmtBytes(x.freed)} liberados` : 'feito')) : esc(x.error)}</span></div>`).join('')}
      </div>`;
    $('#modal-actions').innerHTML = '';
    const close = Object.assign(document.createElement('button'), { className: 'btn primary', textContent: 'Fechar' });
    close.onclick = () => closeModal(true);
    $('#modal-actions').append(close);
    close.focus();
  } catch (e) {
    toast(e.message, 'error');
    go.disabled = false; cancel.disabled = false; go.textContent = 'Tentar de novo';
  } finally {
    delete $('#modal').dataset.busy;
    loadSystem();
  }
}

/* ---------------- Eventos ---------------- */
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || el.tagName === 'INPUT') return;
  const { action, key } = el.dataset;
  if (action === 'toggle-project') {
    state.openProjects.has(key) ? state.openProjects.delete(key) : state.openProjects.add(key);
    localStorageSet('openProjects', JSON.stringify([...state.openProjects]));
    renderProjects(true);
  } else if (action === 'toggle-app') {
    state.openApps.has(key) ? state.openApps.delete(key) : state.openApps.add(key);
    renderApps(true);
  } else if (action === 'kill-app') {
    const app = state.system.apps.find((a) => a.key === key);
    if (app) killPids(app.processes.filter((p) => p.killable).map((p) => p.pid), el.dataset.signal, app.label);
  } else if (action === 'kill-pid') {
    killPids([Number(el.dataset.pid)], el.dataset.signal, `o processo ${el.dataset.pid}`);
  } else if (action === 'stop-container') {
    containerAction(key, 'stop').then(() => loadSystem(true));
  }
});

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.action === 'container-switch') {
    containerAction(el.dataset.key, el.checked ? 'start' : 'stop');
  } else if (el.dataset.action === 'project-switch') {
    // Ligado parcialmente conta como ligado: o clique desliga tudo.
    const p = groupProjects().find((x) => (x.name || '') === el.dataset.key);
    projectAction(el.dataset.key, p && p.running ? 'stop' : 'start');
  }
});

$('#search').addEventListener('input', (e) => { state.search = e.target.value; renderProjects(true); });
// Ao tirar o mouse, aplica a atualização que ficou pendente.
for (const sel of ['#apps', '#projects']) {
  $(sel).addEventListener('mouseleave', () => {
    if (!$(sel).dataset.stale) return;
    sel === '#apps' ? renderApps(true) : renderProjects(true);
  });
}
$('#only-running').checked = state.onlyRunning;
$('#only-running').addEventListener('change', (e) => {
  state.onlyRunning = e.target.checked;
  localStorageSet('onlyRunning', state.onlyRunning ? '1' : '0');
  renderProjects(true);
});
$('#btn-clean').addEventListener('click', openCleanup);

/* ---------------- Atalho no menu ---------------- */
function renderShortcut(s) {
  const b = $('#btn-shortcut');
  b.hidden = false;
  b.disabled = false;
  b.dataset.installed = s.installed && s.current ? '1' : '';
  b.textContent = s.installed && s.current ? '✓ Atalho no menu' : s.installed ? 'Atualizar atalho' : 'Instalar atalho';
  b.title = s.installed && s.current
    ? `Instalado em ${s.path}. Clique para remover.`
    : s.installed ? 'O atalho aponta para outra pasta do projeto. Clique para corrigir.'
      : 'Adiciona o Gerenciador de Recursos ao menu de aplicativos';
}

async function loadShortcut() {
  try { renderShortcut(await api('/api/shortcut')); } catch { /* sem botão */ }
}

$('#btn-shortcut').addEventListener('click', async (e) => {
  const b = e.currentTarget;
  const installed = !!b.dataset.installed;
  if (installed) {
    const ok = await openModal({
      title: 'Remover o atalho do menu?',
      body: '<p>O painel continua funcionando por <span class="mono">npm start</span>; só some do menu de aplicativos. Dá para instalar de novo a qualquer momento.</p>',
      actions: [{ label: 'Cancelar', cls: 'ghost', value: false }, { label: 'Remover', cls: 'danger', value: true }],
    });
    if (!ok) return;
  }
  b.disabled = true;
  try {
    const s = await api('/api/shortcut', { method: installed ? 'DELETE' : 'POST' });
    renderShortcut(s);
    toast(installed ? 'Atalho removido do menu' : 'Atalho instalado. Procure "Gerenciador de Recursos" no menu de aplicativos.');
  } catch (err) {
    b.disabled = false;
    toast(err.message, 'error');
  }
});
loadShortcut();

/* ---------------- Atualização ---------------- */
function setLive(status) {
  const el = $('#live');
  el.className = `live ${status}`;
  el.lastChild.textContent = status === 'paused' ? 'pausado' : status === 'error' ? 'sem conexão' : 'ao vivo';
}

async function loadSystem(force) {
  try {
    state.system = await api('/api/system');
    renderOverview();
    renderApps(force === true);
    setLive('');
  } catch {
    setLive('error');
  }
}

async function loadContainers(force) {
  try {
    const d = await api('/api/containers');
    state.dockerOk = d.available;
    state.dockerError = d.error || '';
    state.containers = d.containers;
    renderProjects(force === true);
  } catch {
    setLive('error');
  }
}

let timers = [];
function startPolling() {
  stopPolling();
  loadSystem();
  loadContainers();
  timers = [setInterval(loadSystem, 3000), setInterval(loadContainers, 5000)];
  setLive('');
}
function stopPolling() {
  timers.forEach(clearInterval);
  timers = [];
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { stopPolling(); setLive('paused'); } else startPolling();
});
startPolling();
