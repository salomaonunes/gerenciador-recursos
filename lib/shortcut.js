'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { run } = require('./run');

const ROOT = path.join(__dirname, '..');
const APPS_DIR = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share'), 'applications');
const DEST = path.join(APPS_DIR, 'gerenciador-recursos.desktop');

// Aspas no padrão do .desktop: o caminho do projeto pode ter espaços.
const quote = (s) => `"${String(s).replace(/(["`$\\])/g, '\\$1')}"`;

async function status() {
  try {
    const txt = await fs.readFile(DEST, 'utf8');
    // Atalho de uma cópia antiga do projeto, em outra pasta, conta como desatualizado.
    return { installed: true, current: txt.includes(path.join(ROOT, 'bin/painel')), path: DEST };
  } catch {
    return { installed: false, current: false, path: DEST };
  }
}

async function install() {
  await fs.mkdir(APPS_DIR, { recursive: true });
  // Atalhos do menu não herdam o PATH do terminal (nvm, asdf…), então grava o node usado agora.
  const content = [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Gerenciador de Recursos',
    'GenericName=Monitor de sistema e containers',
    'Comment=Containers Docker por projeto, memória da máquina e limpeza rápida',
    `Exec=env NODE_BIN=${quote(process.execPath)} ${quote(path.join(ROOT, 'bin/painel'))}`,
    `Icon=${path.join(ROOT, 'public/icon.svg')}`,
    'Terminal=false',
    'Categories=System;Monitor;',
    'Keywords=docker;container;memória;memory;ram;swap;processos;cache;',
    'StartupNotify=false',
    '',
  ].join('\n');
  await fs.writeFile(DEST, content, { mode: 0o755 });
  // Atualiza o índice do menu quando a ferramenta existe; o GNOME também detecta sozinho.
  await run('update-desktop-database', [APPS_DIR], { timeout: 10_000 });
  return status();
}

async function remove() {
  await fs.rm(DEST, { force: true });
  await run('update-desktop-database', [APPS_DIR], { timeout: 10_000 });
  return status();
}

module.exports = { status, install, remove };
