# handover

`@weareikko/handover` runs a Node.js server and reloads it with no lost request. The new version starts, takes over the traffic, and only then the old version leaves. When the new version does not start, the old one stays in service.

It is a small command for a server where a process manager such as Supervisor or systemd already keeps the app alive. It needs Node.js 22.12 or later and has no dependency.

Website: [handover.ikko.dev](https://handover.ikko.dev)

```sh
npm install @weareikko/handover

npx handover dist/index.js --pidfile app.pid
npx handover reload --pidfile app.pid
```

## Why

`supervisorctl restart` and `systemctl restart` stop the old process, then start the new one. Nothing listens on the port in between, and the proxy answers `502`.

`handover` keeps the port open: it uses [`node:cluster`](https://nodejs.org/api/cluster.html), so two versions of the app can share a port for a moment. The app does not change.

Two details make the difference with a simple cluster script:

- An old process first leaves the distribution of the connections, then gets `SIGTERM`. With an immediate `SIGTERM`, a connection on its way to the process gets no answer.
- Node.js destroys the idle connections of a server that closes, and a connection that has just arrived counts as idle. `handover` waits one second, so that its request is read.

The test suite reloads an app 15 times while 18 clients send requests, and accepts no error.

## Start

```sh
handover [start] <file> [options] [-- <arguments of the app>]
```

| Option                      | Role                                                                      | Default                      |
| --------------------------- | ------------------------------------------------------------------------- | ---------------------------- |
| `--cwd <directory>`         | Working directory of the app. A symbolic link is followed at each reload  | Current directory            |
| `--pidfile <file>`          | Where to write the process ID, for `handover reload`                      | None                         |
| `--dotenv <file>`           | Environment file, relative to `--cwd`, read again at each reload          | None                         |
| `--node <path>`             | Node.js binary of the app, relative to `--cwd`, read again at each reload | The one that runs `handover` |
| `--workers <number>`        | Number of app processes                                                   | `1`                          |
| `--start-timeout <seconds>` | Time for a new process to listen                                          | `20`                         |
| `--drain-timeout <seconds>` | Time for an old process to finish its requests, before `SIGTERM`          | `10`                         |
| `--stop-timeout <seconds>`  | Time between `SIGTERM` and `SIGKILL`                                      | `10`                         |

`<file>` is relative to `--cwd`. A variable that already exists in the environment has priority over `--dotenv`. To give options to Node.js, use `NODE_OPTIONS`.

| Signal              | Effect             |
| ------------------- | ------------------ |
| `SIGHUP`            | Reload             |
| `SIGTERM`, `SIGINT` | Stop every process |

When a process of the app stops by itself, `handover` starts a new one. When none can start, `handover` exits with the code `1`: the process manager then starts it again.

## Reload

```sh
handover reload --pidfile <file> [--timeout <seconds>]
```

It sends `SIGHUP`, then waits for the result. The exit code is `0` when the new version is in service, and `1` when it did not start or gave no result in time (60 seconds by default).

## Deploy with releases

Build each version in its own directory, and point a symbolic link to it:

```sh
handover dist/index.js --cwd /srv/app/current --pidfile /srv/app/app.pid --dotenv .env
```

```sh
previous=$(readlink /srv/app/current)
ln -s "/srv/app/releases/$VERSION" /srv/app/next && mv -T /srv/app/next /srv/app/current

if ! handover reload --pidfile /srv/app/app.pid; then
  # The previous version still runs: put its link back for the next start.
  ln -s "$previous" /srv/app/next && mv -T /srv/app/next /srv/app/current
  exit 1
fi
```

A reload loads the new code of the app, not a new version of `handover`: restart the service for that.

### Node.js version

With `--node`, each release has its own version of Node.js, and a reload can change it. For example, [mise](https://mise.jdx.dev) installs the version of the project, and a link in the release points to it:

```sh
# In deploy.sh, in the directory of the new release
mise install
ln -s "$(mise where node)" .node
```

```sh
handover dist/index.js --cwd /srv/app/current --node .node/bin/node --pidfile /srv/app/app.pid
```

- When the binary is missing or cannot run, the reload fails and the previous version stays in service, on its own Node.js.
- Keep the versions that the previous releases use: a rollback needs them, and so does a process that starts again after a crash.
- `handover` itself stays on the Node.js that started it. The two versions can be different: the tests mix Node.js 22, 24 and 26.
- To read `.nvmrc` or `.node-version`, mise needs the setting `idiomatic_version_file_enable_tools = ["node"]`.

### Supervisor

```ini
[program:app]
command=/srv/app/current/node_modules/.bin/handover dist/index.js --cwd /srv/app/current --pidfile /srv/app/app.pid
directory=/srv/app
autorestart=true
stopsignal=TERM
stopwaitsecs=15
```

### systemd

```ini
[Service]
WorkingDirectory=/srv/app
ExecStart=/srv/app/current/node_modules/.bin/handover dist/index.js --cwd /srv/app/current --pidfile /srv/app/app.pid
ExecReload=/srv/app/current/node_modules/.bin/handover reload --pidfile /srv/app/app.pid
KillMode=mixed
Restart=always
```

### Nginx

Use one connection for each request. A kept connection can end with the old process, and Nginx does not send a `POST` again:

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Connection close;
}
```

## Limits

- **Two versions run together** for a moment at each reload. A database migration must work with both.
- **Long connections are cut.** A WebSocket, an event stream or a request that lasts longer than `--drain-timeout` ends with the old process.
- **Memory:** a reload needs room for two versions, and `handover` itself takes one more Node.js process (about 65 MB).
- **Sessions in memory** are lost at each reload, as with a restart.
- **The app must listen on a port.** `handover` does not run scripts or queue workers that listen on nothing.
- **A killed process loses its requests.** Only reloads and stops are graceful.
- **"Started" means "listens".** An app that listens, then fails, is not detected as a broken version.
- Linux and macOS only.

## Library

```js
import { requestReload } from '@weareikko/handover';

await requestReload('/srv/app/app.pid', 60_000);
```

## Agent skill

The package ships the `handover` [agent skill](https://agentskills.io) in [`skills/handover/SKILL.md`](skills/handover/SKILL.md). It teaches coding agents to add `handover` to a project, to write the service and the deploy script, and to diagnose a failed reload. Install it from GitHub:

```sh
npx skills add weareikko/handover
```

Or link the skills of your dependencies into your project, so that the skill matches the installed version:

```sh
npx skills sync
```

## Contributing

Each pull request adds a [changelog fragment](https://github.com/weareikko/changelog) in `.changelog/`. Each merge into `main` releases what the fragments describe. `npm run check` runs all the checks.

## License

[MIT](LICENSE)
