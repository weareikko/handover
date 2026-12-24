/** A site with releases and real processes, for the tests that run the built command. */
import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { request, type RequestOptions } from 'node:http';
import { type AddressInfo, createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { vi } from 'vitest';
import { makeDirectory } from './test-utils.js';

export const BIN = fileURLToPath(new URL('../bin/handover.js', import.meta.url));

/** An app that answers its version. `VERSION`, `HEALTH` and `LISTEN` change with the release. */
const APP = `
import { createServer } from 'node:http';
const port = Number(process.argv[2]);
const started = Date.now();
const age = () => Date.now() - started;
let healthy = false;
const app = (request, response) => {
  if (request.url === '/healthz') {
    response.statusCode = HEALTH;
    if (response.statusCode === 200) healthy = true;
    return response.end();
  }
  response.end(VERSION + (healthy ? '' : ' too early') + ' ' + process.pid);
};
const server = createServer(app);
process.on('SIGTERM', () => server.close(() => process.exit(0)));
LISTEN;
`;

export interface Release {
  /** The status of `/healthz`: an expression. */
  health?: string;
  /** How the app opens its port: a statement. */
  listen?: string;
  /** Another source for the whole app. */
  source?: string;
}

export interface Answers {
  /** The text of each answer, without the process ID, and the number of times it came. */
  versions: Record<string, number>;
  errors: string[];
}

export class Site {
  readonly directory = makeDirectory();
  port = 0;
  /** What the command wrote on the standard error. */
  logs = '';
  #apps: ChildProcess[] = [];

  static async create(): Promise<Site> {
    const site = new Site();
    site.port = await freePort();
    return site;
  }

  path(...names: string[]): string {
    return join(this.directory, ...names);
  }

  /** Write a release, as a build does. */
  build(name: string, { health = '200', listen, source = APP }: Release = {}): string {
    const path = this.path('releases', name);
    mkdirSync(path, { recursive: true });
    const text = source
      .replaceAll('LISTEN', listen ?? "server.listen(port, '127.0.0.1')")
      .replaceAll('HEALTH', health)
      .replaceAll('VERSION', JSON.stringify(name));
    writeFileSync(join(path, 'app.mjs'), text);
    return path;
  }

  /** Point `current` to a release. */
  link(name: string): void {
    rmSync(this.path('next'), { force: true });
    symlinkSync(this.path('releases', name), this.path('next'));
    renameSync(this.path('next'), this.path('current'));
  }

  /** The arguments of `handover start`. */
  command(...options: string[]): string[] {
    const own = ['--cwd', 'current', '--pidfile', 'app.pid', '--drain-timeout', '1', ...options];
    return [BIN, 'app.mjs', ...own, '--', String(this.port)];
  }

  start(...options: string[]): ChildProcess {
    const app = spawn(process.execPath, this.command(...options), { cwd: this.directory });
    app.stderr.on('data', (chunk) => (this.logs += String(chunk)));
    this.#apps.push(app);
    return app;
  }

  async ready(): Promise<void> {
    await vi.waitFor(() => void readFileSync(this.path('app.pid')), { timeout: 10_000 });
  }

  pid(): number {
    return Number(readFileSync(this.path('app.pid'), 'utf8'));
  }

  /** Run a command of `handover`, and give its exit code and all that it printed. */
  async run(...args: string[]): Promise<{ code: number | null; text: string }> {
    const child = spawn(process.execPath, [BIN, ...args], { cwd: this.directory });
    let text = '';
    child.stdout.on('data', (chunk) => (text += String(chunk)));
    child.stderr.on('data', (chunk) => (text += String(chunk)));
    const [code] = (await once(child, 'close')) as [number | null];
    return { code, text };
  }

  reload(): Promise<{ code: number | null; text: string }> {
    return this.run('reload', '--pidfile', 'app.pid');
  }

  get(options: RequestOptions = {}): Promise<string> {
    return get({ host: '127.0.0.1', port: this.port, ...options });
  }

  /** The version that answers now. */
  async version(): Promise<string> {
    return withoutPid(await this.get());
  }

  /** Clients that send requests until the function that it returns is called. */
  load(options: RequestOptions = {}): () => Promise<Answers> {
    const answers: Answers = { versions: {}, errors: [] };
    let running = true;
    const client = async (): Promise<void> => {
      // oxlint-disable-next-line no-unmodified-loop-condition -- changed below
      while (running) {
        // oxlint-disable-next-line no-await-in-loop -- one connection at a time
        await this.get(options).then(
          (text) => {
            const version = withoutPid(text);
            answers.versions[version] = (answers.versions[version] ?? 0) + 1;
          },
          (error: Error) => answers.errors.push(error.message),
        );
      }
    };
    const clients = Array.from({ length: 8 }, client);
    return async () => {
      running = false;
      await Promise.all(clients);
      return answers;
    };
  }

  /** Stop every process, also one that a `--restart` command started. */
  async close(): Promise<void> {
    if (existsSync(this.path('app.pid'))) {
      try {
        process.kill(this.pid(), 'SIGTERM');
      } catch {
        // It has stopped.
      }
    }
    await Promise.all(this.#apps.map(stop));
    const answers = () => this.get().then(Boolean, () => false);
    await vi.waitUntil(async () => !(await answers()), { timeout: 15_000 });
    rmSync(this.directory, { recursive: true, force: true });
  }
}

const withoutPid = (text: string): string => text.replace(/ \d+$/, '');

async function stop(app: ChildProcess): Promise<void> {
  if (app.exitCode !== null || app.signalCode !== null) return;
  app.kill('SIGTERM');
  await once(app, 'exit');
}

export function get(options: RequestOptions): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  const call = request({ agent: false, timeout: 5000, ...options }, (response) => {
    let text = '';
    response.on('data', (chunk) => (text += String(chunk)));
    response.on('end', () => {
      if (response.statusCode === 200) resolve(text);
      else reject(new Error(`status ${response.statusCode}`));
    });
  });
  call.on('timeout', () => call.destroy(new Error('no answer')));
  call.on('error', reject);
  call.end();
  return promise;
}

export async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  return port;
}
