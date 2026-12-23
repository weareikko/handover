/** Runs the built command with real processes and real connections. */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  cpSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import { type AddressInfo, createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeDirectory } from './test-utils.js';

const PACKAGE = fileURLToPath(new URL('..', import.meta.url));
const BIN = join(PACKAGE, 'bin/handover.js');

/** A second version of Node.js, for the tests of `--node`. CI sets it. */
const OTHER_NODE = process.env.HANDOVER_OTHER_NODE;

const APP = `
import { createServer } from 'node:http';
const server = createServer((request, response) => {
  request.resume();
  request.on('end', () => {
    const text = [VERSION, process.env.APP_COLOR, process.pid, process.version].join(' ');
    setTimeout(() => response.end(text), request.url === '/slow' ? 1500 : 0);
  });
}).listen(Number(process.argv[2]), '127.0.0.1');
process.on('SIGTERM', () => server.close(() => process.exit(0)));
// Like a database pool: the process does not leave by itself.
setInterval(() => {}, 1000);
`;

let directory: string;
let port: number;
let app: ChildProcess;

function run(bin: string, ...more: string[]): Promise<void> {
  const options = ['--cwd', 'current', '--pidfile', 'app.pid', '--dotenv', '.env'];
  options.push('--drain-timeout', '3', ...more, '--', String(port));
  app = spawn(process.execPath, [bin, 'app.mjs', ...options], { cwd: directory });
  return vi.waitFor(() => void readFileSync(join(directory, 'app.pid')), { timeout: 10_000 });
}

async function stop(): Promise<void> {
  if (app.exitCode !== null || app.signalCode !== null) return;
  app.kill('SIGTERM');
  await once(app, 'exit');
}

function release(
  name: string,
  { source = APP, color = 'blue', node = process.execPath } = {},
): void {
  const path = join(directory, 'releases', name);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'app.mjs'), source.replace('VERSION', JSON.stringify(name)));
  writeFileSync(join(path, '.env'), `APP_COLOR=${color}\n`);
  symlinkSync(node, join(path, 'node'));
  symlinkSync(path, join(directory, 'next'));
  renameSync(join(directory, 'next'), join(directory, 'current'));
}

function get(path = '/'): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  const call = request(
    { host: '127.0.0.1', port, path, method: 'POST', agent: false, timeout: 5000 },
    (response) => {
      let text = '';
      response.on('data', (chunk) => (text += String(chunk)));
      response.on('end', () => resolve(text));
    },
  );
  call.on('timeout', () => call.destroy(new Error('no answer')));
  call.on('error', reject);
  call.end('body');
  return promise;
}

async function reload(): Promise<number> {
  const child = spawn(process.execPath, [BIN, 'reload', '--pidfile', join(directory, 'app.pid')]);
  const [code] = (await once(child, 'exit')) as [number];
  return code;
}

/** Clients that send requests until `stop()`, which gives the errors and the number of answers. */
function load(): { stop: () => Promise<{ ok: number; errors: string[] }> } {
  let ok = 0;
  const errors: string[] = [];
  let running = true;
  const client = async (path: string): Promise<void> => {
    // oxlint-disable-next-line no-unmodified-loop-condition -- changed below
    while (running) {
      // oxlint-disable-next-line no-await-in-loop -- one connection at a time
      await get(path).then(
        () => (ok += 1),
        (error: Error) => errors.push(`${path} ${error.message}`),
      );
    }
  };
  const clients = ['/slow', '/slow', ...Array.from({ length: 16 }, () => '/')].map(client);
  return {
    stop: async () => {
      running = false;
      await Promise.all(clients);
      return { ok, errors };
    },
  };
}

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port: free } = server.address() as AddressInfo;
  server.close();
  return free;
}

beforeEach(async () => {
  directory = makeDirectory();
  port = await freePort();
  release('v1');
  await run(BIN);
});

afterEach(async () => {
  await stop();
  rmSync(directory, { recursive: true, force: true });
});

describe('handover', () => {
  it('follows the symbolic link and reads the environment file again', async () => {
    await expect(get()).resolves.toMatch(/^v1 blue /);
    release('v2', { color: 'red' });
    await expect(reload()).resolves.toBe(0);
    await expect(get()).resolves.toMatch(/^v2 red /);
    rmSync(join(directory, 'releases', 'v1'), { recursive: true });
    release('v3');
    await expect(reload()).resolves.toBe(0);
    await expect(get()).resolves.toMatch(/^v3 blue /);
  });

  it('still reloads when the release that contains handover is deleted', async () => {
    await stop();
    const installed = join(directory, 'installed');
    for (const path of ['bin', 'dist', 'package.json']) {
      cpSync(join(PACKAGE, path), join(installed, path), { recursive: true });
    }
    await run(join(installed, 'bin/handover.js'));
    rmSync(installed, { recursive: true });
    release('v2');
    await expect(reload()).resolves.toBe(0);
    await expect(get()).resolves.toMatch(/^v2 /);
  });

  it('keeps the old version when the new one does not start', async () => {
    release('v2', { source: "throw new Error('broken')" });
    await expect(reload()).resolves.toBe(1);
    await expect(get()).resolves.toMatch(/^v1 /);
  });

  it('starts a new process when one is killed', async () => {
    const pid = Number((await get()).split(' ')[2]);
    process.kill(pid, 'SIGKILL');
    const text = await vi.waitFor(() => get(), { timeout: 10_000, interval: 100 });
    expect(text).not.toContain(String(pid));
  });

  it('loses no request during reloads', async () => {
    const clients = load();
    for (let round = 0; round < 15; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one reload at a time
      expect(await reload()).toBe(0);
    }
    const { ok, errors } = await clients.stop();
    expect(errors).toEqual([]);
    expect(ok).toBeGreaterThan(1000);
  });

  it('keeps the old version when its Node.js binary is missing or cannot run', async () => {
    await stop();
    await run(BIN, '--node', 'node');
    release('v2', { node: join(directory, 'missing') });
    await expect(reload()).resolves.toBe(1);
    // A directory has the permission to execute, but the system cannot run it.
    release('v3', { node: directory });
    await expect(reload()).resolves.toBe(1);
    await expect(get()).resolves.toMatch(/^v1 /);
    release('v4');
    await expect(reload()).resolves.toBe(0);
    await expect(get()).resolves.toMatch(/^v4 /);
  });

  it('says why it does not start when the Node.js binary is missing', async () => {
    await stop();
    const child = spawn(process.execPath, [BIN, 'app.mjs', '--cwd', 'current', '--node', 'none'], {
      cwd: directory,
    });
    let text = '';
    child.stderr.on('data', (chunk) => (text += String(chunk)));
    const [code] = (await once(child, 'close')) as [number];
    expect(code).toBe(1);
    expect(text).toContain('The app did not start: the Node.js binary cannot run: ENOENT');
  });

  it.skipIf(!OTHER_NODE)('changes the version of Node.js with no lost request', async () => {
    const other = execFileSync(OTHER_NODE!, ['--version'], { encoding: 'utf8' }).trim();
    expect(other).not.toBe(process.version);
    const version = async () => (await get()).split(' ')[3];
    await stop();
    await run(BIN, '--node', 'node');
    const clients = load();
    /* oxlint-disable no-await-in-loop -- one reload at a time */
    for (let round = 0; round < 5; round += 1) {
      release(`other-${round}`, { node: OTHER_NODE });
      expect(await reload()).toBe(0);
      expect(await version()).toBe(other);
      release(`missing-${round}`, { node: join(directory, 'missing') });
      expect(await reload()).toBe(1);
      // The rollback of a release restores its binary too.
      release(`back-${round}`);
      expect(await reload()).toBe(0);
      expect(await version()).toBe(process.version);
    }
    /* oxlint-enable no-await-in-loop */
    release('last', { node: OTHER_NODE });
    expect(await reload()).toBe(0);
    const { ok, errors } = await clients.stop();
    expect(errors).toEqual([]);
    expect(ok).toBeGreaterThan(1000);
    // A crash restarts the app with the same binary.
    process.kill(Number((await get()).split(' ')[2]), 'SIGKILL');
    const text = await vi.waitFor(() => get(), { timeout: 10_000, interval: 100 });
    expect(text.split(' ')[3]).toBe(other);
  });

  it('stops every process on SIGTERM', async () => {
    app.kill('SIGTERM');
    const [code] = (await once(app, 'exit')) as [number];
    expect(code).toBe(0);
    await expect(get()).rejects.toThrow('ECONNREFUSED');
  });
});
