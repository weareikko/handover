---
name: handover
description: Run a Node.js HTTP server with the @weareikko/handover command and reload it with no lost request. Covers the Supervisor and systemd services, the Nginx proxy, a deploy script with release folders and a current link, rollback, and failed reloads. Use when a project contains @weareikko/handover, or when someone wants zero-downtime deploys or reloads of a Node.js server on a Linux server or VPS, runs Node.js under Supervisor or systemd, gets 502 errors during a deploy or restart of a Node.js app, or wants to replace PM2. Do not use for handover notes between people, PHP or static sites, or apps deployed on containers, Kubernetes, Fly.io, Vercel or another platform that replaces instances itself.
license: MIT
---

# handover

`handover` starts a Node.js server in `node:cluster` processes. On a reload, it starts the new version on the same port, waits until it listens or answers a health check, then retires the old version. If the new version does not start, the old one stays in service.

Supervisor or systemd still keeps `handover` itself alive. `handover` does not install Node.js, build the app or configure the proxy.

This skill matches the version of the package that contains it. `npx handover --help` shows the options of the installed version.

## Decide first

Use it when all of these are true:

- The app is a Node.js server that listens on a fixed port. The app code does not change.
- The app runs directly on a Linux or macOS machine, with Node.js 22.12 or later.
- A process manager can run one permanent command.

Do not use it when:

- A platform replaces the instances itself (Kubernetes, Fly.io, Cloud Run…). It already does this work.
- The process does not listen on a port: queue worker, cron job, script. `handover` stops it after `--start-timeout`. Let the process manager restart it.
- The app keeps state in memory that must survive a deploy, or depends on WebSockets or event streams that must not be cut. Each reload ends them after `--drain-timeout`: the clients must connect again.
- The runtime is Bun. Reloads can lose requests there.

## Commands

```sh
handover [start] <file> [options] [-- <arguments of the app>]
handover reload --pidfile <file> [--timeout <seconds>]
handover activate <release> --current <link> --pidfile <file> [--restart <command>] [--keep <number>] [--timeout <seconds>]
```

| Option of `start`           | Role                                                                   | Default               |
| --------------------------- | ---------------------------------------------------------------------- | --------------------- |
| `--cwd <directory>`         | Directory of the app. A symbolic link is followed at each reload       | Current directory     |
| `--pidfile <file>`          | Process ID file, necessary for `handover reload`                       | None                  |
| `--dotenv <file>`           | Environment file, read again at each reload                            | None                  |
| `--node <path>`             | Node.js binary of the app, resolved again at each reload               | Node.js of `handover` |
| `--workers <number>`        | Number of app processes                                                | `1`                   |
| `--health <[:port]path>`    | Path that a new process must answer with 2xx before it goes in service | None: it must listen  |
| `--start-timeout <seconds>` | Time for one new process to listen, and to be healthy                  | `20`                  |
| `--drain-timeout <seconds>` | Time for an old process to finish its requests, before `SIGTERM`       | `10`                  |
| `--stop-timeout <seconds>`  | Time between `SIGTERM` and `SIGKILL`                                   | `10`                  |

Relative paths: `<file>`, `--dotenv` and `--node` start from `--cwd`. **`--cwd`, `--pidfile`, `--current` and the release of `activate` start from the directory where the command runs.** Use absolute paths for these. A time is 2147483 seconds at most (24 days).

| Option of `activate`  | Role                                                                        | Default |
| --------------------- | --------------------------------------------------------------------------- | ------- |
| `--current <link>`    | Symbolic link to the release in service, the `--cwd` of `start`             | Needed  |
| `--pidfile <file>`    | PID file of the app                                                         | Needed  |
| `--restart <command>` | Shell command that starts the app when it does not run. It must return      | None    |
| `--keep <number>`     | Delete the oldest releases that `activate` has marked, and keep this number | All     |
| `--timeout <seconds>` | Time to wait for each reload or start                                       | `60`    |

`activate` changes the link in one step, then reloads the app, or starts it. After a failure, it puts the previous release back (link and app) and exits with `1`. To roll back, activate an older release.

Signals to the `handover` process: `SIGHUP` reloads, `SIGTERM` and `SIGINT` stop.

| Exit code of `reload` and `activate` | Meaning                                                                                              |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `0`                                  | The new version is in service                                                                        |
| `1`                                  | The new version did not start, no app runs with this PID file, or there was no result in `--timeout` |
| `2`                                  | Wrong options                                                                                        |

`start` ends with `0` after a stop signal, `1` when the app cannot start, and `2` for wrong options.

`handover` writes the PID file only when all the processes listen, and are healthy with `--health`: the file shows that the app is ready. The result of the last reload is in `<pidfile>.status`: `{"ok":true}` or `{"ok":false,"error":"…"}`, with the time of the request in `requestedAt`, on the monotonic clock of the system. With `"replaced":true` after a failure, a version that started during this reload is in service, not only the previous one.

## Set up a project

1. Install it as a normal dependency, not a development dependency: `npm install @weareikko/handover`. `npm prune --omit=dev` must keep it.
2. Find the built entry file (see [Entry files](#entry-files)), the port, a health URL and the way the app gets its environment. Do not change the app, except for the points in [Check the app](#check-the-app).
3. Use this directory layout. `current` is the only path that the service configuration knows:

   ```
   /srv/app/.env
   /srv/app/app.pid
   /srv/app/current -> releases/20260102030405
   /srv/app/releases/20260102030405/   # one complete build, with its node_modules
   ```

4. Write the service, the proxy and the deploy script below.
5. Tell the user that the change from the old service to `handover` causes one last short outage. Later deploys do not.
6. Test it: send requests in a loop, run a deploy, and check that every answer is `200`. Send them through Nginx, or with a new connection each: a client that keeps connections open directly to the app loses some. Then deploy a version that throws at its start, and one that answers `500` on the health URL: check that the deploy fails and that the old version still answers.

In the examples, replace `/srv/app`, the user `app`, the port `3000`, the path `/healthz` and `/usr/bin/node` with the values of the project.

### Supervisor

```ini
[program:app]
command=/usr/bin/node /srv/app/current/node_modules/@weareikko/handover/bin/handover.js dist/index.js --cwd /srv/app/current --pidfile /srv/app/app.pid --dotenv .env --health /healthz
directory=/srv/app
user=app
autorestart=true
stopsignal=TERM
stopwaitsecs=15
```

- Give the absolute path of `node`: Supervisor often has a short `PATH`, and `node_modules/.bin/handover` looks for `node` in it.
- `stopwaitsecs` must be longer than `--stop-timeout`.
- Do not use `numprocs` to add processes: they would all want the same port. Use `--workers`.

### systemd

```ini
[Unit]
After=network.target

[Service]
User=app
WorkingDirectory=/srv/app
ExecStart=/usr/bin/node /srv/app/current/node_modules/@weareikko/handover/bin/handover.js dist/index.js --cwd /srv/app/current --pidfile /srv/app/app.pid --dotenv .env --health /healthz
ExecReload=/usr/bin/node /srv/app/current/node_modules/@weareikko/handover/bin/handover.js reload --pidfile /srv/app/app.pid
KillMode=mixed
Restart=always

[Install]
WantedBy=multi-user.target
```

`systemctl reload app` waits for the result and fails when the reload fails. `KillMode=mixed` lets `handover` stop its processes itself.

### Nginx

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Connection close;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

Keep `Connection close`, and no `keepalive` in an `upstream` block: a kept connection can end with the old process, and Nginx does not send a `POST` again. For WebSockets, give them their own `location` with the `Upgrade` headers.

### Deploy script

Run it as the user of the app: the reload sends a signal, and another user is not permitted to. Adapt the part that gets and builds the code, and the `--restart` command.

```bash
#!/usr/bin/env bash
set -euo pipefail

APP=/srv/app
release="$APP/releases/$(date +%Y%m%d%H%M%S)"

# 1. Build, away from the running version.
mkdir -p "$release"
trap 'rm -rf "$release"' ERR
git -C "$APP/repository" fetch --quiet origin main
git -C "$APP/repository" archive FETCH_HEAD | tar -x -C "$release"
ln -s "$APP/.env" "$release/.env"
(cd "$release" && npm ci && npm run build && npm prune --omit=dev)
trap - ERR # From here, handover decides what to delete.

# 2. Put it in service, or go back to the previous release. With systemd: sudo systemctl restart app
"$release/node_modules/.bin/handover" activate "$release" \
  --current "$APP/current" --pidfile "$APP/app.pid" \
  --restart 'sudo supervisorctl restart app' --keep 5
```

- Do not delete the release when `activate` fails: it can still be in service after a timeout. `activate` keeps it to find the cause, and a later deploy deletes it.
- `--restart` is used only when the app does not run. Use a `restart` command, not `start`: the service can be in a loop with an old release. The user of the app needs the permission to run it, for example one line in `sudoers`.
- `--keep` deletes only directories next to the release that contain `.handover-release`, the file that `activate` writes. Releases from before `activate` have no such file: delete them by hand once.
- When the build itself can run twice at the same time, give it its own directory for each run, as here. `activate` has its own lock.

To roll back: `handover activate /srv/app/releases/<older release>` with the same options.

### A Node.js version for each release

With `--node`, a reload can also change the Node.js version of the app. Put a link to the binary in each release. For example, [mise](https://mise.jdx.dev) installs the version of the project. In the deploy script, replace the line that builds:

```bash
export MISE_IDIOMATIC_VERSION_FILE_ENABLE_TOOLS=node # mise then reads .nvmrc and .node-version
(cd "$release" && mise install node && ln -s "$(mise where node)" .node &&
  export PATH="$release/.node/bin:$PATH" && npm ci && npm run build && npm prune --omit=dev)
```

Then add `--node .node/bin/node` to the service command.

- When the binary is missing or cannot run, the reload fails and the old version stays in service on its own Node.js.
- Do not remove a Node.js version that a kept release uses: a rollback and a restart after a crash need it.
- `handover` itself stays on the Node.js of the service command. The two versions can be different.

## Check the app

- **`SIGTERM`:** at a reload, an old process gets no new connection, has `--drain-timeout` to finish, then gets `SIGTERM`. At a stop of the service, `SIGTERM` comes at once: only an app that closes its server on `SIGTERM` finishes its requests. A handler must also exit, or `SIGKILL` ends the process after `--stop-timeout`.
- **Health URL:** give it with `--health`. Without it, `handover` accepts a version as soon as it listens, also when it then answers only errors. A route of the app that is always `200` is enough to start. When the app has no health URL, propose to add one, or use a page that must work, such as `/`.
- **What the health check does:** it runs in the new process and sends `GET <path>` directly to the server of the app, with the host `localhost`, before a client can reach it. Only a status 2xx is good: not a redirection to HTTPS or to a login page.
- **Several ports** (metrics, admin): give the port, `--health :3000/healthz`. With a path only, any HTTP server of the app that answers 2xx is enough.
- **The health URL must not depend on the port of the app itself**, which opens only after the check. Think before it tests a database: when the database is down, no process can start, also after a crash.
- **Two versions run together** for a moment. Database migrations must work with both.
- **Memory:** a reload starts all the new processes before the old ones leave. Plan for twice the memory of the app.

### Entry files

| Framework                  | `<file>`                                                                |
| -------------------------- | ----------------------------------------------------------------------- |
| Nuxt                       | `.output/server/index.mjs`                                              |
| Next.js, standalone        | `.next/standalone/server.js`                                            |
| Next.js                    | `node_modules/next/dist/bin/next`, with `-- start`                      |
| Astro (`@astrojs/node`)    | `dist/server/entry.mjs`                                                 |
| SvelteKit (`adapter-node`) | `build/index.js`                                                        |
| React Router               | `node_modules/.bin/react-router-serve`, with `-- build/server/index.js` |

These, Express, Fastify, Hono, Koa and plain TypeScript files (Node.js 22.18 or later) are tested under load. Never run `npm start` or a shell script: `handover` needs the JavaScript file.

## Number of processes

Use one process, or about one for each CPU when the app is limited by CPU. More makes it slower. With two or more, one crash does not stop the service. The processes share no memory: put sessions, caches and rate limits in Redis or a database first.

## Traps

- **`--dotenv`, not `--env-file`:** Node.js reads `--env-file` itself, also after the name of the script. A variable that already exists in the environment of the service has priority over `--dotenv`.
- **Options for the app go after `--`**, options for Node.js in `NODE_OPTIONS`.
- **`--timeout` of `reload` (60 s) must be longer than `--workers` × `--start-timeout`:** the processes start one after the other. After a timeout, the reload continues, and the new version can still go in service.
- **A reload does not update `handover`**, the options of `start` (`--health`, `--workers`…) or the Node.js that runs it. Restart the service for that, with a short outage. When a tool replaces the service and starts the new process before it stops the old one, keep the same `--pidfile`: the new process waits, then starts at once. An older `handover` refuses an option that it does not know: deploy the new version of the package before you change the service command.
- **Never restart the service in a deploy.** `supervisorctl restart` and `systemctl restart` close the port. Use `activate` or `reload`.
- **A crash starts the version in service again**, also when `current` already points to another release: only a reload follows the link again. This needs releases: with a deploy that overwrites the files in place, a process that starts again after a crash loads the new files, also after a reload that failed.
- **Old releases can be deleted**, also the one that `handover` started from (since 0.0.3): it reads no file of its package after its start. Never delete the release behind `current`, nor the one in service: after a crash, `handover` would follow the link, and its logs would say `does not exist any more`.
- **An old PID file** stays when `handover` is killed (`SIGKILL`, power cut), and its ID can later belong to another process. `reload` and `activate` recognise it with `ps`. Your own scripts must not send a signal with this file alone.
- **SvelteKit** stops slowly when the service stops less than about one second after a reload: its old process waits until `--stop-timeout`. No request is lost.
- **Point `--cwd` to the `current` link**, not to a release. With the path of a release, each reload starts the old code. Do not put the link in `<file>` either (`--cwd /srv/app` with `current/dist/index.js`): a crash would then load the release behind the link.
- **A new version of the package on npm** can take some minutes to become available. A `min-release-age` setting of npm also hides it.

## Diagnose

Read the logs of the service first: `handover` writes lines that start with `[handover]` on the standard error, next to the output of the app. Then read `<pidfile>.status`.

| Symptom                                                   | Cause and solution                                                                                                            |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `No app runs with the PID file …`                         | The app does not run, is not ready, or runs with another `--pidfile`. Check the service and the absolute path                 |
| `the Node.js binary cannot run`                           | The path of `--node` does not exist in the new release, or is not executable. It starts from `--cwd`                          |
| `EACCES` or `kill EPERM`                                  | Another user runs the app. Run the reload as that user                                                                        |
| `The new version did not start: the process exited…`      | The new code fails at its start. Read its error in the logs, or run it by hand on another port. The old version is in service |
| `A version that started during this reload is in service` | Several reloads ran together: a first one succeeded, the last one failed. Read the logs, then reload again                    |
| `no good answer on /healthz after 20 s (…)`               | The parentheses give the last answer of the new version. `no HTTP server`: it opened no port, or not the one of `--health`    |
| `Another activation of … runs`                            | Two deploys at the same time. Wait for the first one, then deploy again if necessary                                          |
| `it does not listen after 20 s`                           | The app does not listen, or starts slowly. Correct it, or increase `--start-timeout` and `--timeout`                          |
| `No result after 60 s`                                    | The reload still runs. Read the logs before you deploy again, and increase `--timeout`                                        |
| `runs with the same PID file: wait until it stops`        | Two services for the same app. Normal for a moment when a service is replaced. Else, delete one of them                       |
| `EADDRINUSE` at the start                                 | Another process has the port: an old PM2, a second service. Stop it                                                           |
| `node: .env: not found`                                   | The `--dotenv` file is missing in the new release. Link it before the reload                                                  |
| The reload succeeds, but the old code answers             | `--cwd` is a release and not the `current` link, or the link did not change                                                   |
| An environment value does not change                      | It exists in the environment of the service, which has priority over `--dotenv`                                               |
| `502` during a deploy                                     | The script restarts the service, Nginx keeps connections to the app, or a request lasts longer than `--drain-timeout`         |
| `502` after a crash of a process                          | With one process, nothing answers until the new one listens. Use two processes                                                |
| The service starts again and again                        | The version behind `current` cannot start. Point the link to a release that works                                             |
