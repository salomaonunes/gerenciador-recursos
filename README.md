# Gerenciador de Recursos

Painel local (sem dependências, só Node 18+) pra:

- **Projetos e containers**: containers Docker agrupados pelo projeto do Compose, com RAM e CPU de cada um, portas clicáveis e um switch pra ligar/desligar o container ou o projeto inteiro.
- **Memória da máquina**: RAM em uso, cache, swap e CPU, com alerta quando a memória disponível fica abaixo de 12%.
- **Quem mais está pesando**: aplicações agrupadas (Chrome, VS Code, Node…) por memória real (PSS), com **Encerrar** (SIGTERM), **Forçar** (SIGKILL) e **Parar container** pros processos que vêm do Docker. Expanda a linha pra agir processo a processo.
- **Atalho no menu**: botão no topo instala (ou remove) o "Gerenciador de Recursos" no menu de aplicativos. O atalho sobe o painel se não estiver rodando e abre o navegador.
- **Liberar memória**: descarta o cache de páginas do kernel e esvazia o swap (pede a senha numa janela do sistema), apaga temporários antigos, cache de miniaturas, cache de build do Docker e lixeira.

## Rodar

```bash
npm start            # http://localhost:4782
# ou: sobe em segundo plano e abre o navegador
./bin/painel
# atalho no menu de aplicativos (o mesmo que o botão "Instalar atalho" no topo do painel)
./bin/instalar-atalho
```

Porta diferente: `PORT=5000 npm start`.

## Segurança

- O servidor escuta só em `127.0.0.1` e recusa requisições com outro `Host` (proteção contra DNS rebinding).
- Ações (POST) exigem o cabeçalho `X-Painel: 1`, que outro site não consegue mandar sem CORS.
- Só encerra processos do seu usuário. Processos da sessão gráfica (gnome-shell, Xwayland, pipewire, dbus…), o Docker e o próprio painel são protegidos.
- Root só é usado pra `drop_caches` e `swapoff/swapon`, via `sudo -n` (se você tiver NOPASSWD) ou `pkexec` (janela de senha). Os comandos são fixos, nada vem da requisição.

## Limpeza: o que cada item faz

| Item | Comando | Observação |
|---|---|---|
| Cache de páginas | `sync; echo 3 > /proc/sys/vm/drop_caches` | O Linux já devolve cache sozinho; ajuda pouco fora de casos de swap cheio. |
| Swap | `swapoff -a && swapon -a` | Só roda se a RAM disponível couber o swap + 1,5 GB. |
| Temporários | apaga seus arquivos em `/tmp` e `/var/tmp` sem modificação há 24h e que nenhum processo tem aberto | Pula sockets de sessão (X11, ssh, tmux, claude, vscode). |
| Miniaturas | `~/.cache/thumbnails/*` | |
| Docker | `docker builder prune -f` + `docker image prune -f` | Não mexe em containers nem volumes. |
| Lixeira | `~/.local/share/Trash` | Desmarcado por padrão. |

## Estrutura

```
server.js        HTTP + rotas da API
lib/docker.js    lista, stats (em segundo plano) e ações de containers/projetos
lib/system.js    /proc: memória, CPU, processos agrupados e kill
lib/cleanup.js   prévia e execução da limpeza
lib/shortcut.js  instala/remove o atalho .desktop
public/          interface (HTML, CSS e JS puros)
```
