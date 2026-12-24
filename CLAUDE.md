# CLAUDE.md

## Project

`@weareikko/handover` is a Node.js `>=22.12`, ESM TypeScript CLI and library with no runtime dependency. `start` runs a server in `node:cluster` processes and replaces them on `SIGHUP` with no lost request; `reload` sends the signal and waits for the result; `activate` puts a release directory in service.

## Commands

- Install: `npm ci`
- Full local check: `npm run check` (lint, format, types, tests)
- Tests: `npm test` (builds first: the integration tests run `bin/handover.js` from `dist/`)
- Coverage: `npm run test:ci`
- Installed package: `npm run test:package` (packs, installs in an empty project, starts, reloads, stops)
- Build: `npm run build`
- Real frameworks: `npm run test:frameworks -- <name>` (`frameworks/run.js`, installs the app; its own workflow, `frameworks.yml`)
- Proofs and replay: `npm run proofs` (needs Docker)
- Landing page: `npm run site:dev`, `npm run site:build` (to `site/dist/`)

## Architecture map

- `src/supervisor.ts`: the logic of start, reload, replacement and stop. No I/O: `fork` is injected.
- `src/start.ts`: connects the supervisor to `node:cluster`, the signals and the PID file.
- `src/pidfile.ts`: PID file, status file (`<pidfile>.status`), `writerOf()` (is the process of a PID file still the one that wrote it?) and `requestReload()`.
- `src/preload.ts`: code loaded in each app process with `--import`; delays `closeIdleConnections()`, and adds the health check.
- `src/health.ts`: `gate()` runs in each app process. It keeps the servers out of the cluster until one answers `--health`.
- `src/activate.ts`: link, reload or restart, return to the previous release, deletion of old releases. `src/lock.ts`: one activation at a time.
- `src/config.ts`: argv. `src/cli.ts`: `main(argv, runtime)`, help and version. `src/errors.ts`: errors with a hint.
- `proofs/`: a Lean model of `supervisor.ts` with its theorems, and the replay that compares both. After a change of `supervisor.ts`, change `Handover/Model.lean` too. Not in the npm package.
- `site/`: the landing page, not in the npm package. One font size, two weights, black and white, four columns: keep it so. `demo.ts` gives each frame of the demo, `main.ts` plays it and changes the theme. `vite.config.ts` writes `_headers`, with the hashes of the inline code for the security policy: add no `style` attribute and no other origin. The options, the limits and the examples repeat the README: change both.

## Rules that the tests protect

- Retire an old process with `disconnect()` first, and `SIGTERM` only after the drain time. The other order loses requests. A process that listened in a start that fails can have requests too: retire it in the same way.
- Resolve the symbolic link of `--cwd` once for each round (`locate()`), never in `config.ts`: each round of a reload must follow it again, and all its processes use the same directory. A replacement after a crash uses the directory of the last round that succeeded, and follows the link only when this directory does not exist any more. Do not resolve the entry file: `node_modules/.bin` contains links.
- Read no file of the package after the start: a deploy can delete the release that contains it.
- `gate()` becomes text in a `data:` URL: use nothing from outside the function. It replaces the private `cluster._getServer()`: test a change with each supported version of Node.js.
- The health check must never use the shared port: the old process could answer.
- At a stop, `SIGTERM` comes before `disconnect()`, which closes the servers of the app before its own handler can. Each process gets `SIGTERM` once, and the time before `SIGKILL` counts from it.
- `activate` deletes only directories that contain its marker, and never deletes after a failure.
- `cluster.setupPrimary()` cannot choose the Node.js binary: `start.ts` changes `process.execPath` only during the synchronous `cluster.fork()`.
- Do not name an option `--env-file`: Node.js reads it itself, even after the name of the script.
- A reload asked during a reload starts one more round, so that the last code wins.
- A request takes only its own result: `requestedAt` in the status file is not before the request. The field stays optional: a deploy can replace the package and not the running process.
- A replacement that started before a reload serves only while processes are missing (`#standIns`). `run()` ends by itself only when no process is in service and none is starting.

## Testing guidance

- Colocated tests: `foo.ts` → `foo.test.ts`. Coverage thresholds are 100% (98% branches).
- Unit tests use `FakeWorker` and fake timers. `*integration.test.ts` use real processes and connections, and accept no request error; `src/test-site.ts` builds their releases. In `src/integration.test.ts`, the clients check each answer, and a control test shows that they find the errors of a plain restart; with `GITHUB_STEP_SUMMARY`, it writes the measured numbers. The test that changes the version of Node.js runs only when `HANDOVER_OTHER_NODE` is the path of a second Node.js binary: CI sets it.

## Release and repository notes

- Commit messages: English, imperative mood, no conventional commit prefix.
- **Never edit `CHANGELOG.md` directly.** Each pull request adds a fragment `.changelog/<slug>.md`. Do not write the pull request number. Set the `no-changelog` label for changes users do not see.
- Each merge into `main` releases with the `Release` workflow (`publish.yml`): the version comes from the fragments, and no fragment means no release. Do not tag or publish by hand. Tags have no `v` prefix.
- `site.yml` deploys the landing page to Cloudflare Pages (https://handover.ikko.dev): `main` to production, a pull request of this repository to a preview.
- npm trusted publishing is bound to `publish.yml`: keep the publish job in that file.
- This repository is public: no client name, server name or internal link.
