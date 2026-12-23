/** Runs the built command with real processes and real connections. */
import { type ChildProcess, spawn } from 'node:child_process';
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

const APP = `
import { createServer } from 'node:http';
const server = createServer((request, response) => {
  request.resume();
  request.on('end', () => {
    const text = [VERSION, process.env.APP_COLOR, process.pid].join(' ');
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

function run(bin: string): Promise<void> {
  const options = ['--cwd', 'current', '--pidfile', 'app.pid', '--dotenv', '.env'];
  options.push('--drain-timeout', '3', '--', String(port));
  app = spawn(process.execPath, [bin, 'app.mjs', ...options], { cwd: directory });
  return vi.waitFor(() => void readFileSync(join(directory, 'app.pid')), { timeout: 10_000 });
}

async function stop(): Promise<void> {
  if (app.exitCode !== null || app.signalCode !== null) return;
  app.kill('SIGTERM');
  await once(app, 'exit');
}

function release(name: string, { source = APP, color = 'blue' } = {}): void {
  const path = join(directory, 'releases', name);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'app.mjs'), source.replace('VERSION', JSON.stringify(name)));
  writeFileSync(join(path, '.env'), `APP_COLOR=${color}\n`);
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
    const counts = { ok: 0 };
    const errors: string[] = [];
    let running = true;
    const client = async (path: string): Promise<void> => {
      // oxlint-disable-next-line no-unmodified-loop-condition -- changed below
      while (running) {
        // oxlint-disable-next-line no-await-in-loop -- one connection at a time
        await get(path).then(
          () => (counts.ok += 1),
          (error: Error) => errors.push(`${path} ${error.message}`),
        );
      }
    };
    const clients = ['/slow', '/slow', ...Array.from({ length: 16 }, () => '/')].map(client);
    for (let round = 0; round < 15; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one reload at a time
      expect(await reload()).toBe(0);
    }
    running = false;
    await Promise.all(clients);
    expect(errors).toEqual([]);
    expect(counts.ok).toBeGreaterThan(1000);
  });

  it('stops every process on SIGTERM', async () => {
    app.kill('SIGTERM');
    const [code] = (await once(app, 'exit')) as [number];
    expect(code).toBe(0);
    await expect(get()).rejects.toThrow('ECONNREFUSED');
  });
});
