# CLAUDE.md

## Project

`@weareikko/handover` is a Node.js `>=22.12`, ESM TypeScript CLI and library with no runtime dependency. `start` runs a server in `node:cluster` processes and replaces them on `SIGHUP` with no lost request; `reload` sends the signal and waits for the result.

## Commands

- Install: `npm ci`
- Full local check: `npm run check` (lint, format, types, tests)
- Tests: `npm test` (builds first: the integration tests run `bin/handover.js` from `dist/`)
- Coverage: `npm run test:ci`
- Build: `npm run build`
- Landing page: `npm run site:dev`, `npm run site:build` (to `site/dist/`)

## Architecture map

- `src/supervisor.ts`: the logic of start, reload, replacement and stop. No I/O: `fork` is injected.
- `src/start.ts`: connects the supervisor to `node:cluster`, the signals and the PID file.
- `src/pidfile.ts`: PID file, status file (`<pidfile>.status`) and `requestReload()`.
- `src/preload.ts`: code loaded in each app process with `--import`; delays `closeIdleConnections()`.
- `src/config.ts`: argv. `src/cli.ts`: `main(argv, runtime)`, help and version. `src/errors.ts`: errors with a hint.
- `site/`: the landing page, not in the npm package. One font size, two weights, black and white, four columns: keep it so. `demo.ts` gives each frame of the demo, `main.ts` plays it and changes the theme. `vite.config.ts` writes `_headers`, with the hashes of the inline code for the security policy: add no `style` attribute and no other origin. The options, the limits and the examples repeat the README: change both.

## Rules that the tests protect

- Retire an old process with `disconnect()` first, and `SIGTERM` only after the drain time. The other order loses requests.
- Never resolve the symbolic link of `--cwd`: each reload must follow it again.
- Read no file of the package after the start: a deploy can delete the release that contains it.
- `cluster.setupPrimary()` cannot choose the Node.js binary: `start.ts` changes `process.execPath` only during the synchronous `cluster.fork()`.
- Do not name an option `--env-file`: Node.js reads it itself, even after the name of the script.
- A reload asked during a reload starts one more round, so that the last code wins.

## Testing guidance

- Colocated tests: `foo.ts` → `foo.test.ts`. Coverage thresholds are 100% (98% branches).
- Unit tests use `FakeWorker` and fake timers. `src/integration.test.ts` uses real processes and connections, and accepts no request error. The test that changes the version of Node.js runs only when `HANDOVER_OTHER_NODE` is the path of a second Node.js binary: CI sets it.

## Release and repository notes

- Commit messages: English, imperative mood, no conventional commit prefix.
- **Never edit `CHANGELOG.md` directly.** Each pull request adds a fragment `.changelog/<slug>.md`. Do not write the pull request number. Set the `no-changelog` label for changes users do not see.
- Each merge into `main` releases with the `Release` workflow (`publish.yml`): the version comes from the fragments, and no fragment means no release. Do not tag or publish by hand. Tags have no `v` prefix.
- `site.yml` deploys the landing page to Cloudflare Pages (https://handover.ikko.dev): `main` to production, a pull request of this repository to a preview.
- npm trusted publishing is bound to `publish.yml`: keep the publish job in that file.
- This repository is public: no client name, server name or internal link.
