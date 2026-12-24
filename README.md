# handover

`@weareikko/handover` runs a Node.js server and reloads it with no lost request. The new version starts, takes over the traffic, and only then the old version leaves. When the new version does not start, the old one stays in service.

It is a small command for a server where a process manager such as Supervisor or systemd already keeps the app alive. It needs Node.js 22.12 or later and has no dependency.

Website: [handover.ikko.dev](https://handover.ikko.dev)

```sh
npm install @weareikko/handover

npx handover dist/index.js --pidfile app.pid --health /healthz
npx handover reload --pidfile app.pid
```

## Why

`supervisorctl restart` and `systemctl restart` stop the old process, then start the new one. Nothing listens on the port in between, and the proxy answers `502`.

`handover` keeps the port open: it uses [`node:cluster`](https://nodejs.org/api/cluster.html), so two versions of the app can share a port for a moment. The app does not change.

Two details make the difference with a simple cluster script:

- An old process first leaves the distribution of the connections, then gets `SIGTERM`. With an immediate `SIGTERM`, a connection on its way to the process gets no answer. With several processes, the ones that listened in a start that fails leave in the same way.
- Node.js destroys the idle connections of a server that closes, and a connection that has just arrived counts as idle. `handover` waits one second, so that its request is read.

The test suite reloads an app 15 times, each time to a new version, while 18 clients send requests. It checks each answer, and accepts no error. The same clients find errors when the app restarts without `handover`.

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
| `--health <[:port]path>`    | What a new process must answer before it goes in service                  | None: it must listen         |
| `--start-timeout <seconds>` | Time for a new process to listen, and to be healthy                       | `20`                         |
| `--drain-timeout <seconds>` | Time for an old process to finish its requests, before `SIGTERM`          | `10`                         |
| `--stop-timeout <seconds>`  | Time between `SIGTERM` and `SIGKILL`                                      | `10`                         |

`<file>` is relative to `--cwd`. A variable that already exists in the environment has priority over `--dotenv`. To give options to Node.js, use `NODE_OPTIONS`. A time is 2147483 seconds at most (24 days), the longest timer of Node.js.

| Signal              | Effect             |
| ------------------- | ------------------ |
| `SIGHUP`            | Reload             |
| `SIGTERM`, `SIGINT` | Stop every process |

When another `handover` runs with the same PID file, the new one waits until it stops, then starts at once. A process manager can so start the service with a new command before it stops the old one.

When a process of the app stops by itself, `handover` starts a new one with the version in service, also when the link of `--cwd` has changed: only a reload follows the link again. When the directory of the version in service does not exist any more, the new process follows the link, and the logs say so. When no process can start, `handover` exits with the code `1`: the process manager then starts it again.

## Health check

Without `--health`, a new process goes in service as soon as it listens on a port. An app that opens another port first, or that listens and then answers only errors, replaces a good version.

```sh
handover dist/index.js --pidfile app.pid --health /healthz
```

With `--health`, a new process goes in service only when it answers this path with a status 2xx. `handover` asks every 100 milliseconds, until `--start-timeout`. The rule is the same for the first start, a reload, and a process that starts again after a crash. A reload needs no option: it uses the options of `handover start`.

The old and the new process share the port, so a request to the port could reach the old one. The check does not use the port:

- In the new process, `handover` keeps each server out of the cluster. The app believes that its server listens, but no client can reach it.
- It gives a private connection directly to the server object of the app, and sends `GET <path>` through it.
- After a good answer, it opens all the ports of the process. Only then the old process leaves.

What to know:

- **Several ports:** with a path only, a good answer from any HTTP server of the app is enough. Give the port of the main server: `--health :3000/healthz`.
- **Any address:** the check works the same for `127.0.0.1`, another address, IPv6 and a Unix socket. It also works for HTTPS, without a control of the certificate.
- **Several processes:** with `--workers`, each new process has its own check, one after the other.
- **The request** comes from `127.0.0.1`, with the host `localhost` and the user agent `handover`. A redirection is not a good answer.
- **The app must not need its own port to become healthy:** the port opens only after the check.
- **HTTP/1.1 only:** an HTTP/2 server, or a server that asks for a client certificate, cannot pass the check.
- **Only at the start:** an app that becomes unhealthy later stays in service.
- **Choose what the path tests.** When it tests the database and the database is down, no process can start.

## Reload

```sh
handover reload --pidfile <file> [--timeout <seconds>]
```

It sends `SIGHUP`, then waits for the result. The exit code is `0` when the new version is in service, and `1` when it did not start or gave no result in time (60 seconds by default). When several reloads are asked at the same time, the first new version can start and the last one fail: the exit code is `1`, and the message says that a version that started during the reload is in service. An old PID file is safe: `handover` sends no signal to a process that is not the one that wrote it.

## Deploy with releases

Build each version in its own directory, and point a symbolic link to the one in service:

```sh
handover dist/index.js --cwd /srv/app/current --pidfile /srv/app/app.pid --dotenv .env --health /healthz
```

After the build, one command does the rest:

```sh
handover activate "/srv/app/releases/$VERSION" \
  --current /srv/app/current \
  --pidfile /srv/app/app.pid \
  --restart 'sudo supervisorctl restart app' \
  --keep 5
```

| Option                | Role                                                                              | Default |
| --------------------- | --------------------------------------------------------------------------------- | ------- |
| `--current <link>`    | The symbolic link to the release in service, the `--cwd` of `start`               | Needed  |
| `--pidfile <file>`    | The PID file of the app                                                           | Needed  |
| `--restart <command>` | Shell command that starts the app when it does not run                            | None    |
| `--keep <number>`     | Number of releases to keep. The others are deleted                                | All     |
| `--timeout <seconds>` | Time to wait for each reload or start. Longer than the start of all the processes | `60`    |

1. It points the link to the release, in one step.
2. It reloads the app. When the app does not run (first deploy, crash), it runs the `--restart` command and waits until the app is ready.
3. When the release does not start, it puts the link back to the previous release, and exits with the code `1`. The previous version is still in service, or `handover` reloads it or starts it again. On a first deploy, it removes the link.
4. When the release is in service, it deletes the old ones, and exits with the code `0`.

To go back to an older release, activate it again: it is the same command.

In detail:

- **`--keep` deletes only what `activate` has put in service.** It marks each release with a file `.handover-release`, and looks only at the directories next to the new release. It never deletes the active release, the previous one, or a directory without this file. The releases that did not start go first.
- **The failed release stays on the disk**, so that you can find the cause.
- **No result in `--timeout`:** the new version could still go in service later. `handover` puts the link back and reloads again, so that the previous release has the last word. The new version can answer for a moment.
- **One activation at a time:** a second one for the same link fails at once. A killed activation blocks nothing.
- **The command runs as the user of the app:** another user cannot send the signal.
- **It refuses** a link that is a real directory, and a release that contains the link or the PID file.

A reload loads the new code of the app, not a new version of `handover`, nor new options of `handover start`: restart the service for that.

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
command=/srv/app/current/node_modules/.bin/handover dist/index.js --cwd /srv/app/current --pidfile /srv/app/app.pid --health /healthz
directory=/srv/app
autorestart=true
stopsignal=TERM
stopwaitsecs=15
```

### systemd

```ini
[Service]
WorkingDirectory=/srv/app
ExecStart=/srv/app/current/node_modules/.bin/handover dist/index.js --cwd /srv/app/current --pidfile /srv/app/app.pid --health /healthz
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

## Tested frameworks

A CI job reloads a small app of each framework under load, with and without `--health`, and accepts no failed request.

| Framework                   | File to run                                                             |
| --------------------------- | ----------------------------------------------------------------------- |
| Express, Fastify, Hono, Koa | Your server file                                                        |
| TypeScript without a build  | Your `.ts` file, with Node.js 22.18 or later                            |
| Nuxt                        | `.output/server/index.mjs`                                              |
| Next.js, standalone         | `.next/standalone/server.js`                                            |
| Next.js, `next start`       | `node_modules/next/dist/bin/next`, with `-- start`                      |
| Astro (`@astrojs/node`)     | `dist/server/entry.mjs`                                                 |
| SvelteKit (`adapter-node`)  | `build/index.js`                                                        |
| React Router                | `node_modules/.bin/react-router-serve`, with `-- build/server/index.js` |

The apps are in [`frameworks/`](frameworks). Run one with `npm run test:frameworks -- nuxt`.

## Limits

- **Two versions run together** for a moment at each reload. A database migration must work with both.
- **Long connections are cut.** A WebSocket, an event stream or a request that lasts longer than `--drain-timeout` ends with the old process.
- **Memory:** a reload needs room for two versions, and `handover` itself takes one more Node.js process (about 65 MB).
- **Sessions in memory** are lost at each reload, as with a restart.
- **The app must listen on a port.** `handover` does not run scripts or queue workers that listen on nothing.
- **A killed process loses its requests.** Only reloads and stops are graceful.
- **A crash starts the same directory again, not the same files.** With a deploy that overwrites the files in place, no previous code exists: a process that starts again after a crash loads the new files, also before the reload or after a reload that failed. Use [releases](#deploy-with-releases).
- **Only a link in the path of `--cwd` is safe after a crash.** A path outside `--cwd`, or a link inside it, is read again at each start of a process. For example, with `--cwd /srv/app` and the file `current/dist/index.js`, a crash loads the code that `current` gives now. Use `--cwd /srv/app/current`.
- **Without `--health`, "started" means "listens".** An app that listens, then fails, is not detected as a broken version. With it, `handover` checks the app at its start only.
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

## Proofs

The order of the operations in a reload is easy to break. [Lean 4](https://lean-lang.org) checks proofs about a model of `src/supervisor.ts`, in [`proofs/`](proofs/). They hold for every number of processes and every sequence of events:

- **No gap:** a reload retires a process in service only when all the new processes listen and are alive.
- **Safe failure:** a round of a reload that fails retires no process in service. When several requests come during one reload, a first round can succeed and the last one fail: the reload then reports a failure, and says that a version that started during the reload is in service. Without these words, only processes from before the reload are in service.
- **Crashes:** `handover` ends by itself only when no process is in service and no process is starting. A replacement that started before a reload, and listens after it, serves only while processes are missing: the last code takes its place as soon as it listens.
- **Version:** all the processes of a start, or of a round of a reload, run the version that this round found. A process that replaces a crashed one runs the version of the last round that succeeded, whatever the link is. So a version that was only refused never enters service. There is one exception: when the version in service does not exist any more, the replacement follows the link.
- **Order:** outside a full stop, a process leaves the distribution of the connections first, and gets `SIGTERM` only after the drain time. It is true for the old processes, and for the new ones that listened in a start that fails. Each process gets `SIGTERM` once, also in a full stop, and the time before `SIGKILL` counts from it.
- **The last code wins:** a reload reports a success only when the processes in service were all started after the last request.
- **Clean stop:** after a stop, no process starts, and `handover` ends only when no process is alive.

The proofs are about the model, not about the TypeScript code. A replay limits the difference: it sends thousands of random sequences of events to the real supervisor, with fake processes and fake timers, and the model must give the same effects in the same order.

The proofs assume that Node.js and the kernel work as the model describes: [`Model.lean`](proofs/Handover/Model.lean) has the list. They do not prove that a start, a reload or a stop ends. They do not prove "no lost request" as a whole: only the tests with real connections check it.

`npm run proofs` checks the proofs and the replay. It needs Docker. `HANDOVER_SEED` changes the first seed and `HANDOVER_TRACE_COUNT` the number of sequences.

## Contributing

Each pull request adds a [changelog fragment](https://github.com/weareikko/changelog) in `.changelog/`. Each merge into `main` releases what the fragments describe. `npm run check` runs all the checks, except the tests of the frameworks.

## License

[MIT](LICENSE)
