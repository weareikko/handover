/**
 * Checks the package as a user gets it: packs it, installs the archive in an
 * empty project, then starts, reloads and stops an app with the installed command.
 * Run `npm run build` first.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const directory = mkdtempSync(join(tmpdir(), 'handover-package-'));
const project = join(directory, 'project');
const pidfile = join(project, 'app.pid');
const handover = join(project, 'node_modules/.bin/handover');

let app;

/** The app has its own process group: this also kills the processes that handover started. */
function killAll() {
  try {
    if (app?.pid) process.kill(-app.pid, 'SIGKILL');
  } catch {
    // The group is empty: every process has stopped.
  }
}

/** The app also fails when this script is gone, and `handover` then stops. */
function release(version) {
  const source = version
    ? `import { createServer } from 'node:http';
const checkScript = () => process.kill(${process.pid}, 0);
checkScript();
setInterval(checkScript, 1000).unref();
const server = createServer((request, response) => response.end('${version}'));
server.listen(Number(process.argv[2]), '127.0.0.1');
process.on('SIGTERM', () => server.close(() => process.exit(0)));`
    : "throw new Error('broken');";
  writeFileSync(join(project, 'app.mjs'), source);
}

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

async function waitForPidFile() {
  const end = Date.now() + 20_000;
  while (!existsSync(pidfile)) {
    assert.ok(app.exitCode === null && app.signalCode === null, 'the app stopped at its start');
    assert.ok(Date.now() < end, 'the app did not start in 20 s');
    // oxlint-disable-next-line no-await-in-loop -- poll the PID file
    await delay(50);
  }
}

async function check() {
  mkdirSync(project);
  const pack = ['pack', '--ignore-scripts', '--pack-destination', directory];
  execFileSync('npm', pack, { cwd: root, stdio: 'inherit' });
  const archive = readdirSync(directory).find((name) => name.endsWith('.tgz'));
  writeFileSync(join(project, 'package.json'), '{ "private": true, "type": "module" }');
  const install = ['install', '--no-audit', '--no-fund', join(directory, archive)];
  execFileSync('npm', install, { cwd: project, stdio: 'inherit' });

  const port = await freePort();
  /** One connection for each request: a kept connection stays on the old process. */
  const version = async () => {
    const call = request({ host: '127.0.0.1', port, agent: false, timeout: 5000 });
    call.on('timeout', () => call.destroy(new Error('no answer')));
    call.end();
    const [response] = await once(call, 'response');
    assert.equal(response.statusCode, 200);
    return text(response);
  };
  const reload = () =>
    spawnSync(handover, ['reload', '--pidfile', pidfile, '--timeout', '20'], { stdio: 'inherit' });

  release('v1');
  app = spawn(handover, ['app.mjs', '--pidfile', pidfile, '--', String(port)], {
    cwd: project,
    detached: true,
    stdio: 'inherit',
  });
  await waitForPidFile();
  assert.equal(await version(), 'v1');
  console.log('ok: the installed command starts the app');

  release('v2');
  assert.equal(reload().status, 0);
  assert.equal(await version(), 'v2');
  console.log('ok: the installed command reloads the app');

  release();
  assert.equal(reload().status, 1);
  assert.equal(await version(), 'v2');
  console.log('ok: a broken version is refused');

  release('v3');
  const code = `import { requestReload } from '@weareikko/handover';
await requestReload(process.argv[2], 20_000);`;
  writeFileSync(join(project, 'reload.mjs'), code);
  execFileSync(process.execPath, ['reload.mjs', pidfile], { cwd: project, stdio: 'inherit' });
  assert.equal(await version(), 'v3');
  console.log('ok: requestReload() of the package reloads the app');

  const exit = once(app, 'exit', { signal: AbortSignal.timeout(20_000) });
  app.kill('SIGTERM');
  assert.deepEqual(await exit, [0, null]);
  assert.equal(existsSync(pidfile), false);
  await assert.rejects(version(), { code: 'ECONNREFUSED' });
  console.log('ok: the app stops');
}

// Without its app, the check fails, then cleans up.
process.once('SIGINT', killAll);
process.once('SIGTERM', killAll);
try {
  await check();
} finally {
  killAll();
  rmSync(directory, { recursive: true, force: true });
}
