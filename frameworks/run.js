/**
 * Reload real apps under load, with and without `--health`, and accept no failed request:
 *
 *   npm run build && node frameworks/run.js [name…]
 */
import { execSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const RELOADS = 3;
const CLIENTS = 8;
/** An app must not wait for `SIGKILL`, which comes after 10 s. */
const LONGEST_STOP = 5000;

/** The arguments of `handover start` for each app. */
const APPS = {
  astro: ['dist/server/entry.mjs'],
  express: ['server.js'],
  fastify: ['server.js'],
  hono: ['server.js'],
  koa: ['server.js'],
  next: ['node_modules/next/dist/bin/next', '--', 'start', '-H', '127.0.0.1'],
  'next-standalone': ['.next/standalone/server.js'],
  nuxt: ['.output/server/index.mjs'],
  'react-router': ['node_modules/.bin/react-router-serve', '--', 'build/server/index.js'],
  sveltekit: ['build/index.js'],
  typescript: ['server.ts'],
};

const BIN = join(import.meta.dirname, '../bin/handover.js');

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  return port;
}

/** Send requests until the function that it returns is called, which gives the results. */
function load(port) {
  const results = { ok: 0, failed: {} };
  let running = true;
  const send = () =>
    new Promise((resolve) => {
      const fail = (reason) => {
        results.failed[reason] = (results.failed[reason] ?? 0) + 1;
        resolve();
      };
      const call = request({ host: '127.0.0.1', port, agent: false, timeout: 5000 }, (response) => {
        let text = '';
        response.on('data', (chunk) => (text += chunk));
        response.on('error', (error) => fail(error.code));
        response.on('end', () => {
          if (response.statusCode !== 200) fail(`status ${response.statusCode}`);
          else if (!text.includes('hello')) fail('wrong text');
          else resolve((results.ok += 1));
        });
      });
      call.on('timeout', () => call.destroy(new Error('no answer')));
      call.on('error', (error) => fail(error.code ?? error.message));
      call.end();
    });
  const clients = Array.from({ length: CLIENTS }, async () => {
    // oxlint-disable-next-line no-unmodified-loop-condition -- changed below
    while (running) await send();
  });
  return async () => {
    running = false;
    await Promise.all(clients);
    return results;
  };
}

/** Start the app, reload it under load, stop it. Returns what went wrong. */
async function check(name, directory, options) {
  const pidfile = join(directory, 'app.pid');
  const port = await freePort();
  const [entry, ...rest] = APPS[name];
  const app = spawn(
    process.execPath,
    [BIN, entry, '--cwd', directory, '--pidfile', pidfile, ...options, ...rest],
    {
      env: {
        ...process.env,
        NODE_ENV: 'production',
        HOST: '127.0.0.1',
        HOSTNAME: '127.0.0.1',
        PORT: String(port),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let logs = '';
  for (const stream of [app.stdout, app.stderr]) stream.on('data', (chunk) => (logs += chunk));
  const problems = [];
  try {
    while (!existsSync(pidfile) && app.exitCode === null) await delay(50);
    if (app.exitCode !== null) return [`it does not start:\n${logs}`];

    const finish = load(port);
    for (let round = 0; round < RELOADS; round += 1) {
      await delay(500);
      const reload = spawn(process.execPath, [BIN, 'reload', '--pidfile', pidfile], {
        stdio: 'inherit',
      });
      const [code] = await once(reload, 'exit');
      if (code !== 0) problems.push(`reload ${round + 1} failed`);
    }
    await delay(500);
    const { ok, failed } = await finish();
    if (ok < 100) problems.push(`only ${ok} answers`);
    if (Object.keys(failed).length > 0) problems.push(`failed: ${JSON.stringify(failed)}`);

    // The process that the last reload replaced leaves first.
    await delay(1500);
    const start = Date.now();
    app.kill('SIGTERM');
    const [code] = await once(app, 'exit');
    const time = Date.now() - start;
    if (code !== 0) problems.push(`exit code ${code}`);
    if (time > LONGEST_STOP) problems.push(`it stops in ${time} ms`);
    console.log(`${name} ${options.join(' ')}: ${ok} answers, stop in ${time} ms`);
    if (problems.length > 0) problems.push(logs.slice(-2000));
    return problems;
  } finally {
    if (app.exitCode === null) app.kill('SIGKILL');
    rmSync(pidfile, { force: true });
  }
}

const names = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(APPS);
for (const name of names) {
  if (!Object.hasOwn(APPS, name))
    throw new Error(`No app "${name}": ${Object.keys(APPS).join(', ')}`);
  const directory = join(import.meta.dirname, name.replace('-standalone', ''));
  const env = {
    ...process.env,
    CI: '1',
    NEXT_TELEMETRY_DISABLED: '1',
    ASTRO_TELEMETRY_DISABLED: '1',
  };
  if (name.endsWith('-standalone')) env.STANDALONE = '1';
  const run = (command) => execSync(command, { cwd: directory, env, stdio: ['ignore', 2, 2] });
  run('npm install --no-package-lock --no-audit --no-fund --loglevel=error');
  run('npm run build --if-present');
  for (const options of [[], ['--health', '/']]) {
    const problems = await check(name, directory, options);
    if (problems.length > 0) {
      console.error(`${name} ${options.join(' ')}: ${problems.join('\n')}`);
      process.exitCode = 1;
    }
  }
}
