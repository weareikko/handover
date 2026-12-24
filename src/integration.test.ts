/** Runs the built command with real processes and real connections. */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { text as readText } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { processes, requestReload, statusFile } from './pidfile.js';
import { BIN, freePort } from './test-site.js';
import { makeDirectory } from './test-utils.js';

const PACKAGE = fileURLToPath(new URL('..', import.meta.url));

/** A second version of Node.js, for the tests of `--node`. CI sets it. */
const OTHER_NODE = process.env.HANDOVER_OTHER_NODE;

/**
 * Answers with its version, and with the body of the request. `/slow` answers in
 * two parts. It fails when the test process is gone, and `handover` then stops:
 * an interrupted run leaves no process.
 */
const APP = `
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';
const checkTest = () => process.kill(Number(process.env.APP_TEST), 0);
checkTest();
appendFileSync(process.env.APP_PIDS, process.pid + '\\n');
const server = createServer((request, response) => {
  let body = '';
  request.on('data', (chunk) => (body += chunk));
  request.on('end', () => {
    const text = [VERSION, process.env.APP_COLOR, process.pid, process.version, body].join(' ');
    if (request.url !== '/slow') return response.end(text);
    response.write(text.slice(0, 5));
    setTimeout(() => response.end(text.slice(5)), 1500);
  });
}).listen(Number(process.argv[2]), '127.0.0.1');
process.on('SIGTERM', () => server.close(() => process.exit(0)));
// Like a database pool: the process does not leave by itself.
setInterval(checkTest, 1000);
`;

const BROKEN = "throw new Error('broken')";

/** The first process of this release listens, the next one stops 300 ms later. No SIGTERM handler. */
const HALF_BROKEN = `
import { mkdirSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
if (!mkdirSync('started', { recursive: true })) {
  await sleep(300);
  throw new Error('broken');
}
${APP.replace(/^process.on.*$/m, '')}`;

/** The second process of this release stops 3 s after its start. The others listen. */
const SECOND_BROKEN = `
import { appendFileSync as count, readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
count('starts', '.');
if (readFileSync('starts', 'utf8').length === 2) {
  await sleep(3000);
  throw new Error('broken');
}
${APP}`;

interface Release {
  name: string;
  color: string;
  /** The version of Node.js that runs it. */
  version: string;
}

interface Result {
  requests: number;
  errors: string[];
}

let directory: string;
let port: number;
let app: ChildProcess;
/** Every release of the test, oldest first. */
let releases: Release[];
/** The index of the release that the last start or successful reload put in service. */
let inService: number;
let sent = 0;
let clients: { stop: () => Promise<Result> } | undefined;

const environment = (): NodeJS.ProcessEnv => ({
  ...process.env,
  APP_PIDS: join(directory, 'pids'),
  APP_TEST: String(process.pid),
});

/** The process IDs of the app, in the order of their start. */
const startedPids = (): number[] =>
  readFileSync(join(directory, 'pids'), 'utf8').trim().split('\n').map(Number);

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

async function run(bin: string, ...more: string[]): Promise<void> {
  const options = ['--cwd', 'current', '--pidfile', 'app.pid', '--dotenv', '.env'];
  options.push('--drain-timeout', '3', ...more, '--', String(port));
  app = spawn(process.execPath, [bin, 'app.mjs', ...options], {
    cwd: directory,
    env: environment(),
  });
  await vi.waitFor(() => readFileSync(join(directory, 'app.pid')), { timeout: 10_000 });
  inService = releases.length - 1;
}

async function stop(): Promise<void> {
  if (app.exitCode !== null || app.signalCode !== null) return;
  app.kill('SIGTERM');
  await once(app, 'exit');
}

function release(
  name: string,
  { source = APP, color = 'blue', node = process.execPath, version = process.version } = {},
): void {
  releases.push({ name, color, version });
  const path = join(directory, 'releases', name);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'app.mjs'), source.replace('VERSION', JSON.stringify(name)));
  writeFileSync(join(path, '.env'), `APP_COLOR=${color}\n`);
  symlinkSync(node, join(path, 'node'));
  symlinkSync(path, join(directory, 'next'));
  renameSync(join(directory, 'next'), join(directory, 'current'));
}

function send(path: string, body: string): Promise<{ status?: number; text: string }> {
  const { promise, resolve, reject } = Promise.withResolvers<{ status?: number; text: string }>();
  const call = request(
    { host: '127.0.0.1', port, path, method: 'POST', agent: false, timeout: 5000 },
    (response) => {
      // It rejects when the connection ends before the end of the answer.
      readText(response).then((text) => resolve({ status: response.statusCode, text }), reject);
    },
  );
  call.on('timeout', () => call.destroy(new Error('no answer')));
  call.on('error', reject);
  call.end(body);
  return promise;
}

/**
 * Send one request on a new connection. It accepts only a complete answer, from
 * the release in service when the request starts, or from a later one: a reload
 * can finish while the request is on its way.
 */
async function get(path = '/'): Promise<string> {
  const oldest = inService;
  sent += 1;
  const body = `request-${sent}`;
  const { status, text } = await send(path, body);
  if (status !== 200) throw new Error(`status ${status}`);
  const [name, , pid] = text.split(' ');
  const index = releases.findIndex((item) => item.name === name);
  const { color, version } = releases[index] ?? {};
  if (!Number(pid) || text !== [name, color, pid, version, body].join(' ')) {
    throw new Error(`wrong answer "${text}"`);
  }
  if (index < oldest) throw new Error(`${name} answers after ${releases[oldest]?.name}`);
  return text;
}

/** Run `handover reload`. After a success, `get()` refuses the previous releases. */
async function reload(): Promise<number> {
  const newest = releases.length - 1;
  const child = spawn(process.execPath, [BIN, 'reload', '--pidfile', join(directory, 'app.pid')]);
  const [code] = (await once(child, 'exit')) as [number];
  if (code === 0) inService = newest;
  return code;
}

/** 18 clients that send requests until `stop()`, which gives the errors and the number of requests. */
function load(): { stop: () => Promise<Result> } {
  let requests = 0;
  const errors: string[] = [];
  let running = true;
  const client = async (path: string): Promise<void> => {
    /* oxlint-disable no-await-in-loop -- one connection at a time */
    // oxlint-disable-next-line no-unmodified-loop-condition -- changed below
    while (running) {
      requests += 1;
      try {
        await get(path);
      } catch (error) {
        errors.push(`${path} ${(error as Error).message}`);
        // A refused connection fails at once: do not count thousands of them.
        await sleep(10);
      }
    }
    /* oxlint-enable no-await-in-loop */
  };
  const all = ['/slow', '/slow', ...Array.from({ length: 16 }, () => '/')].map(client);
  clients = {
    stop: async () => {
      running = false;
      await Promise.all(all);
      return { requests, errors };
    },
  };
  return clients;
}

/** The measured numbers, for the summary of GitHub Actions. */
const evidence: string[] = [];

function record(scenario: string, events: string, { requests, errors }: Result): void {
  evidence.push(`| ${scenario} | ${events} | ${requests} | ${errors.length} |`);
}

beforeEach(async () => {
  directory = makeDirectory();
  port = await freePort();
  releases = [];
  release('v1');
  await run(BIN);
});

afterEach(async () => {
  // A test that fails leaves its clients.
  await clients?.stop();
  clients = undefined;
  await stop();
  rmSync(directory, { recursive: true, force: true });
});

afterAll(() => {
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (!summary || evidence.length === 0) return;
  const title = `### Requests during reloads, Node.js ${process.version}`;
  const header = '| Scenario | Events | Requests | Errors |\n| --- | --- | ---: | ---: |';
  appendFileSync(summary, `${title}\n\n${header}\n${evidence.join('\n')}\n\n`);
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
    release('v2', { source: BROKEN });
    await expect(reload()).resolves.toBe(1);
    await expect(get()).resolves.toMatch(/^v1 /);
  });

  it('gives to a request its own result, not the one of the reload before it', async () => {
    const pidfile = join(directory, 'app.pid');
    const wait = 'await new Promise((resolve) => setTimeout(resolve, 1500));\nconst server =';
    release('v2', { source: APP.replace('const server =', wait) });
    app.kill('SIGHUP');
    await vi.waitFor(() => expect(startedPids()).toHaveLength(2), { timeout: 5000 });
    // Time to read the wrong result.
    release('v3', { source: `setTimeout(() => { ${BROKEN} }, 500)` });
    const request_ = requestReload(pidfile, 10_000, {
      ...processes,
      // The first reload ends after the look at its old result, and before the signal.
      kill: (pid, signal) => {
        if (signal === 'SIGHUP') {
          const end = Date.now() + 5000;
          while (!existsSync(statusFile(pidfile)) && Date.now() < end);
        }
        return process.kill(pid, signal);
      },
    });
    await expect(request_).rejects.toThrow('The new version did not start');
    await expect(get()).resolves.toMatch(/^v2 /);
  });

  it('starts a new process when one is killed', async () => {
    const pid = Number((await get()).split(' ')[2]);
    process.kill(pid, 'SIGKILL');
    const text = await vi.waitFor(() => get(), { timeout: 10_000, interval: 100 });
    expect(text).not.toContain(String(pid));
  });

  it('replaces a process with the version in service during a reload that fails', async () => {
    await stop();
    await run(BIN, '--workers', '2');
    const [, killed, kept] = startedPids();
    // A process that lives less than one second is replaced later.
    await sleep(1100);
    release('v2', { source: SECOND_BROKEN });
    let ended = false;
    const reloaded = reload().finally(() => (ended = true));
    const starts = join(directory, 'releases/v2/starts');
    await vi.waitFor(() => expect(readFileSync(starts, 'utf8')).toBe('..'), { timeout: 5000 });
    process.kill(killed!, 'SIGKILL');
    await vi.waitFor(() => expect(startedPids()).toHaveLength(5), { timeout: 2000 });
    expect(ended).toBe(false);
    await expect(reloaded).resolves.toBe(1);
    // The first process of v2 listened: it finishes its requests, then leaves.
    const [refused, replacement] = startedPids().slice(3);
    await vi.waitFor(() => expect(isRunning(refused!)).toBe(false), { timeout: 10_000 });
    const answers = await Promise.all(Array.from({ length: 100 }, () => get()));
    expect(new Set(answers.map((text) => text.split(' ')[0]))).toEqual(new Set(['v1']));
    const pids = new Set(answers.map((text) => Number(text.split(' ')[2])));
    expect(pids).toEqual(new Set([kept, replacement]));
  });

  it('takes a new release at a reload, not at a crash', async () => {
    const pid = Number((await get()).split(' ')[2]);
    release('v2', { color: 'red' });
    process.kill(pid, 'SIGKILL');
    const text = await vi.waitFor(() => get(), { timeout: 10_000, interval: 100 });
    expect(text).toMatch(/^v1 blue /);
    expect(text).not.toContain(String(pid));
    await expect(reload()).resolves.toBe(0);
    await expect(get()).resolves.toMatch(/^v2 red /);
  });

  it('follows the link after a crash when the release in service is deleted', async () => {
    let logs = '';
    app.stderr!.on('data', (chunk) => (logs += String(chunk)));
    const pid = Number((await get()).split(' ')[2]);
    release('v2');
    rmSync(join(directory, 'releases/v1'), { recursive: true });
    process.kill(pid, 'SIGKILL');
    const text = await vi.waitFor(() => get(), { timeout: 10_000, interval: 100 });
    expect(text).toMatch(/^v2 /);
    expect(logs).toContain('releases/v1 does not exist any more: the new process runs ');
  });

  it('refuses an answer that is late, cut, wrong or from an old release', async () => {
    await stop();
    release('v2');
    const answer = (name: string, body: string) =>
      `${name} blue ${process.pid} ${process.version} ${body}`;
    const server = createServer(async (incoming, response) => {
      const body = await readText(incoming);
      const text = answer('v2', body);
      if (incoming.url === '/right') response.end(text);
      if (incoming.url === '/status') response.writeHead(502).end(text);
      if (incoming.url === '/short') response.end(text.slice(0, -1));
      if (incoming.url === '/old') response.end(answer('v1', body));
      if (incoming.url === '/stalled') response.write(text);
      if (incoming.url === '/cut') response.write(text, () => response.destroy());
    }).listen(port, '127.0.0.1');
    await once(server, 'listening');
    inService = 1;
    await Promise.all([
      expect(get('/right')).resolves.toMatch(/^v2 /),
      expect(get('/status')).rejects.toThrow('status 502'),
      expect(get('/short')).rejects.toThrow('wrong answer'),
      expect(get('/old')).rejects.toThrow('v1 answers after v2'),
      expect(get('/cut')).rejects.toThrow('aborted'),
      expect(get('/silent')).rejects.toThrow('no answer'),
      expect(get('/stalled')).rejects.toThrow('no answer'),
    ]);
    server.closeAllConnections();
    server.close();
  });

  it('finds lost requests when the app restarts without handover', async () => {
    await stop();
    const startAlone = async (): Promise<void> => {
      app = spawn(process.execPath, ['app.mjs', String(port)], {
        cwd: join(directory, 'current'),
        env: { ...environment(), APP_COLOR: 'blue' },
      });
      await vi.waitFor(() => get(), { timeout: 10_000 });
    };
    await startAlone();
    const running = load();
    await sleep(500);
    await stop();
    await startAlone();
    const result = await running.stop();
    record('Control: stop, then start, without handover', '1 restart', result);
    expect(result.errors.length).toBeGreaterThan(0);
    expect(result.requests).toBeGreaterThan(result.errors.length);
    // The app lost these requests: the clients did not refuse a good answer.
    const lost = /ECONNREFUSED|ECONNRESET|socket hang up/;
    expect(result.errors.filter((error) => !lost.test(error))).toEqual([]);
  });

  it('loses no request during reloads, and serves each new version', async () => {
    const deploy = async (first: number, last: number): Promise<void> => {
      /* oxlint-disable no-await-in-loop -- one reload at a time */
      for (let round = first; round <= last; round += 1) {
        release(`round-${round}`, { color: round % 2 ? 'red' : 'blue' });
        expect(await reload()).toBe(0);
        expect(await get()).toMatch(new RegExp(`^round-${round} `));
      }
      /* oxlint-enable no-await-in-loop */
    };
    const running = load();
    await deploy(1, 7);
    release('broken', { source: BROKEN });
    expect(await reload()).toBe(1);
    expect(await get()).toMatch(/^round-7 /);
    await deploy(8, 15);
    const result = await running.stop();
    record('1 process', '15 reloads, 1 refused reload', result);
    expect(result.errors).toEqual([]);
    expect(result.requests).toBeGreaterThan(1000);
  });

  it('replaces every process of --workers 3 with no lost request', async () => {
    await stop();
    rmSync(join(directory, 'pids'));
    await run(BIN, '--workers', '3');
    let previous = startedPids();
    expect(previous).toHaveLength(3);
    const running = load();
    /* oxlint-disable no-await-in-loop -- one reload at a time */
    for (let round = 1; round <= 5; round += 1) {
      const count = startedPids().length;
      release(`round-${round}`);
      expect(await reload()).toBe(0);
      // The processes write their IDs: the distribution of the connections does not matter.
      const fresh = startedPids().slice(count);
      expect(fresh).toHaveLength(3);
      await vi.waitFor(() => expect(previous.filter(isRunning)).toEqual([]), { timeout: 15_000 });
      expect(fresh.filter(isRunning)).toEqual(fresh);
      previous = fresh;
    }
    /* oxlint-enable no-await-in-loop */
    const result = await running.stop();
    record('3 processes', '5 reloads', result);
    expect(result.errors).toEqual([]);
    expect(result.requests).toBeGreaterThan(1000);
  });

  it('loses no request of the processes that listened when the others do not start', async () => {
    await stop();
    await run(BIN, '--workers', '3');
    const running = load();
    /* oxlint-disable no-await-in-loop -- one reload at a time */
    for (let round = 1; round <= 5; round += 1) {
      const count = startedPids().length;
      release(`half-${round}`, { source: HALF_BROKEN });
      expect(await reload()).toBe(1);
      const fresh = startedPids().slice(count);
      expect(fresh).toHaveLength(1);
      await vi.waitFor(() => expect(fresh.filter(isRunning)).toEqual([]), { timeout: 15_000 });
    }
    /* oxlint-enable no-await-in-loop */
    const result = await running.stop();
    record('3 processes', '5 reloads refused at the second process', result);
    expect(result.errors).toEqual([]);
    expect(result.requests).toBeGreaterThan(1000);
  });

  it('finishes the requests of a first start that fails', async () => {
    await stop();
    release('half', { source: HALF_BROKEN });
    inService = 1;
    app = spawn(
      process.execPath,
      [
        BIN,
        'app.mjs',
        '--cwd',
        'current',
        '--dotenv',
        '.env',
        '--workers',
        '3',
        '--',
        String(port),
      ],
      { cwd: directory, env: environment() },
    );
    const exited = once(app, 'exit');
    // The process that listens gets this request before the second one stops.
    const answer = await vi.waitFor(() => get('/slow'), { timeout: 10_000, interval: 20 });
    expect(answer).toMatch(/^half /);
    await expect(exited).resolves.toEqual([1, null]);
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
    const running = load();
    /* oxlint-disable no-await-in-loop -- one reload at a time */
    for (let round = 0; round < 5; round += 1) {
      release(`other-${round}`, { node: OTHER_NODE, version: other });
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
    release('last', { node: OTHER_NODE, version: other });
    expect(await reload()).toBe(0);
    const result = await running.stop();
    record(`Node.js ${process.version} and ${other}`, '11 reloads, 5 refused reloads', result);
    expect(result.errors).toEqual([]);
    expect(result.requests).toBeGreaterThan(1000);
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
