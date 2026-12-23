---
name: handover
description: Run a Node.js HTTP server with the @weareikko/handover command and reload it with no lost request. Covers the Supervisor and systemd services, the Nginx proxy, a deploy script with release folders and a current link, rollback, and failed reloads. Use when a project contains @weareikko/handover, or when someone wants zero-downtime deploys or reloads of a Node.js server on a Linux server or VPS, runs Node.js under Supervisor or systemd, gets 502 errors during a deploy or restart of a Node.js app, or wants to replace PM2. Do not use for handover notes between people, PHP or static sites, or apps deployed on containers, Kubernetes, Fly.io, Vercel or another platform that replaces instances itself.
license: MIT
---

# handover

`handover` starts a Node.js server in `node:cluster` processes. On a reload, it starts the new version on the same port, waits until it listens, then retires the old version. If the new version does not start, the old one stays in service.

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
```

| Option of `start`           | Role                                                             | Default               |
| --------------------------- | ---------------------------------------------------------------- | --------------------- |
| `--cwd <directory>`         | Directory of the app. A symbolic link is followed at each reload | Current directory     |
| `--pidfile <file>`          | Process ID file, necessary for `handover reload`                 | None                  |
| `--dotenv <file>`           | Environment file, read again at each reload                      | None                  |
| `--node <path>`             | Node.js binary of the app, resolved again at each reload         | Node.js of `handover` |
| `--workers <number>`        | Number of app processes                                          | `1`                   |
| `--start-timeout <seconds>` | Time for one new process to listen                               | `20`                  |
| `--drain-timeout <seconds>` | Time for an old process to finish its requests, before `SIGTERM` | `10`                  |
| `--stop-timeout <seconds>`  | Time between `SIGTERM` and `SIGKILL`                             | `10`                  |

Relative paths: `<file>`, `--dotenv` and `--node` start from `--cwd`. **`--cwd` and `--pidfile` start from the directory where the command runs.** Use absolute paths for these two.

Signals to the `handover` process: `SIGHUP` reloads, `SIGTERM` and `SIGINT` stop.

| Exit code of `reload` | Meaning                                                                                              |
| --------------------- | ---------------------------------------------------------------------------------------------------- |
| `0`                   | The new version is in service                                                                        |
| `1`                   | The new version did not start, no app runs with this PID file, or there was no result in `--timeout` |
| `2`                   | Wrong options                                                                                        |

`start` ends with `0` after a stop signal, `1` when the app cannot start, and `2` for wrong options.

`handover` writes the PID file only when all the processes listen: the file shows that the app is ready. The result of the last reload is in `<pidfile>.status`: `{"ok":true}` or `{"ok":false,"error":"…"}`.

## Set up a project

1. Install it as a normal dependency, not a development dependency: `npm install @weareikko/handover`. `npm prune --omit=dev` must keep it.
2. Find the built entry file, the port and the way the app gets its environment. Do not change the app, except for the points in [Check the app](#check-the-app).
3. Use this directory layout. `current` is the only path that the service configuration knows:

   ```
   /srv/app/.env
   /srv/app/app.pid
   /srv/app/current -> releases/20260102030405
   /srv/app/releases/20260102030405/   # one complete build, with its node_modules
   ```

4. Write the service, the proxy and the deploy script below.
5. Tell the user that the change from the old service to `handover` causes one last short outage. Later deploys do not.
6. Test it: send requests in a loop, run a deploy, and check that every answer is `200`. Send them through Nginx, or with a new connection each: a client that keeps connections open directly to the app loses some. Then deploy a version that throws at its start, and check that the deploy fails and the old version still answers.

In the examples, replace `/srv/app`, the user `app`, the port `3000` and `/usr/bin/node` with the values of the project.

### Supervisor

```ini
[program:app]
command=/usr/bin/node /srv/app/current/node_modules/@weareikko/handover/bin/handover.js dist/index.js --cwd /srv/app/current --pidfile /srv/app/app.pid --dotenv .env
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
ExecStart=/usr/bin/node /srv/app/current/node_modules/@weareikko/handover/bin/handover.js dist/index.js --cwd /srv/app/current --pidfile /srv/app/app.pid --dotenv .env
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

Run it as the user of the app: the reload sends a signal, and another user is not permitted to. Adapt the part that gets and builds the code, and `start_service`.

```bash
#!/usr/bin/env bash
set -euo pipefail

APP=/srv/app
KEEP=5
release="$APP/releases/$(date +%Y%m%d%H%M%S)"

# The first start, or a start after a crash. Later deploys only reload.
start_service() { sudo supervisorctl start app; } # systemd: sudo systemctl start app

exec 9>"$APP/deploy.lock"
flock -n 9 || { echo 'Another deploy runs.' >&2; exit 1; }

# 1. Build, away from the running version.
mkdir -p "$release"
trap 'rm -rf "$release"' ERR
git -C "$APP/repository" fetch --quiet origin main
git -C "$APP/repository" archive FETCH_HEAD | tar -x -C "$release"
ln -s "$APP/.env" "$release/.env"
(cd "$release" && npm ci && npm run build && npm prune --omit=dev)
trap - ERR

# 2. Switch the link in one step, then reload.
point_to() { ln -sfn "$1" "$APP/next" && mv -T "$APP/next" "$APP/current"; }
previous=$(readlink "$APP/current" || true)
point_to "$release"

# After a crash, the ID in an old PID file can belong to another process.
running() {
  local pid
  pid=$(cat "$APP/app.pid" 2>/dev/null) && kill -0 "$pid" 2>/dev/null &&
    ps -o args= -p "$pid" | grep -q handover
}
reload_or_start() {
  if running; then
    "$release/node_modules/.bin/handover" reload --pidfile "$APP/app.pid"
  else
    rm -f "$APP/app.pid"
    start_service || true
    for _ in $(seq 60); do running && return 0; sleep 0.5; done
    return 1
  fi
}

if ! reload_or_start; then
  echo 'The new version did not start.' >&2
  # The old version still runs. Put its link back: the next start or crash uses this link.
  if [ -n "$previous" ]; then point_to "$previous"; else rm -f "$APP/current"; fi
  rm -rf "$release"
  exit 1
fi

# 3. Keep the last releases.
find "$APP/releases" -mindepth 1 -maxdepth 1 -type d | sort -r | tail -n +$((KEEP + 1)) | xargs -r rm -rf
echo "In service: $release"
```

To roll back, point `current` to an older release and run `handover reload`.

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
- **"Listening" is not "healthy":** `handover` accepts a version as soon as it listens. Call `listen()` after the database connection and the other necessary checks. If this is not possible, request a health URL after the reload, and roll back when it fails.
- **Two versions run together** for a moment. Database migrations must work with both.
- **Memory:** a reload starts all the new processes before the old ones leave. Plan for twice the memory of the app.

## Number of processes

Use one process, or about one for each CPU when the app is limited by CPU. More makes it slower. With two or more, one crash does not stop the service. The processes share no memory: put sessions, caches and rate limits in Redis or a database first.

## Traps

- **`--dotenv`, not `--env-file`:** Node.js reads `--env-file` itself, also after the name of the script. A variable that already exists in the environment of the service has priority over `--dotenv`.
- **Options for the app go after `--`**, options for Node.js in `NODE_OPTIONS`.
- **`--timeout` of `reload` (60 s) must be longer than `--workers` × `--start-timeout`:** the processes start one after the other. After a timeout, the reload continues, and the new version can still go in service.
- **A reload does not update `handover`** or the Node.js that runs it. Restart the service for that, with a short outage.
- **Never restart the service in a deploy.** `supervisorctl restart` and `systemctl restart` close the port. Use `reload`.
- **Old releases can be deleted**, also the one that `handover` started from (since 0.0.3): it reads no file of its package after its start. Never delete the release behind `current`.
- **An old PID file** stays when `handover` is killed (`SIGKILL`, power cut). Its ID can later belong to another process, and `handover reload` sends `SIGHUP` to it. Check the command of the process first, as the deploy script does.
- **Point `--cwd` to the `current` link**, not to a release. With the path of a release, each reload starts the old code.
- **A new version of the package on npm** can take some minutes to become available. A `min-release-age` setting of npm also hides it.

## Diagnose

Read the logs of the service first: `handover` writes lines that start with `[handover]` on the standard error, next to the output of the app. Then read `<pidfile>.status`.

| Symptom                                              | Cause and solution                                                                                                            |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `No process ID in …`                                 | The app does not run, is not ready, or runs with another `--pidfile`. Check the service and the absolute path                 |
| `did not get the signal: kill ESRCH`                 | The PID file is old: `handover` was killed. Start the service                                                                 |
| `the Node.js binary cannot run`                      | The path of `--node` does not exist in the new release, or is not executable. It starts from `--cwd`                          |
| `EACCES` or `kill EPERM`                             | Another user runs the app. Run the reload as that user                                                                        |
| `The new version did not start: the process exited…` | The new code fails at its start. Read its error in the logs, or run it by hand on another port. The old version is in service |
| `it does not listen after 20 s`                      | The app does not listen, or starts slowly. Correct it, or increase `--start-timeout` and `--timeout`                          |
| `No result after 60 s`                               | The reload still runs. Read the logs before you deploy again, and increase `--timeout`                                        |
| `EADDRINUSE` at the start                            | Another process has the port: an old PM2, a second service. Stop it                                                           |
| `node: .env: not found`                              | The `--dotenv` file is missing in the new release. Link it before the reload                                                  |
| The reload succeeds, but the old code answers        | `--cwd` is a release and not the `current` link, or the link did not change                                                   |
| An environment value does not change                 | It exists in the environment of the service, which has priority over `--dotenv`                                               |
| `502` during a deploy                                | The script restarts the service, Nginx keeps connections to the app, or a request lasts longer than `--drain-timeout`         |
| `502` after a crash of a process                     | With one process, nothing answers until the new one listens. Use two processes                                                |
| The service starts again and again                   | The version behind `current` cannot start. Point the link to a release that works                                             |
