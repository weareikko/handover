import { spawn } from 'node:child_process';
import cluster, { type Worker } from 'node:cluster';
import { EventEmitter, once } from 'node:events';
import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import type { StartConfig } from './config.js';
import { now, statusFile } from './pidfile.js';
import { defaultStartRuntime, start, type StartRuntime } from './start.js';
import { FakeWorker, makeDirectory } from './test-utils.js';

function setup(overrides: Partial<StartConfig> = {}) {
  const directory = makeDirectory();
  const config: StartConfig = {
    command: 'start',
    entry: join(directory, 'app.js'),
    args: ['--flag'],
    cwd: directory,
    pidfile: join(directory, 'app.pid'),
    envFile: join(directory, '.env'),
    workers: 1,
    startTimeout: 1000,
    drainTimeout: 0,
    stopTimeout: 1000,
    ...overrides,
  };
  const signals = new EventEmitter();
  const setupPrimary = vi.fn<StartRuntime['setupPrimary']>();
  const fork = () => {
    const worker = new FakeWorker();
    queueMicrotask(() => worker.listen());
    return worker;
  };
  const log = vi.fn<(message: string) => void>();
  return { config, signals, setupPrimary, runtime: { log, setupPrimary, fork, signals } };
}

describe('start', () => {
  it('writes the PID, reloads on SIGHUP and cleans up on SIGTERM', async () => {
    const { config, signals, setupPrimary, runtime } = setup();
    const run = start(config, runtime);
    await vi.waitFor(() => expect(existsSync(config.pidfile!)).toBe(true));
    const requestedAt = now();
    signals.emit('SIGHUP');
    const status = await vi.waitFor(() =>
      JSON.parse(readFileSync(statusFile(config.pidfile!), 'utf8')),
    );
    expect(status).toEqual({ ok: true, requestedAt: expect.stringMatching(/^\d+$/) });
    expect(BigInt(status.requestedAt) >= requestedAt).toBe(true);
    signals.emit('SIGTERM');
    await expect(run).resolves.toBe(0);
    expect(existsSync(config.pidfile!)).toBe(false);
    expect(signals.eventNames()).toEqual([]);
    const settings = setupPrimary.mock.calls[0]![0];
    expect(settings).toMatchObject({ exec: config.entry, args: ['--flag'], cwd: config.cwd });
    expect(settings.execArgv[1]).toMatch(/^data:text\/javascript,/);
    expect(settings.execArgv[2]).toBe(`--env-file=${config.envFile}`);
  });

  it('gives the health check to the processes', async () => {
    const { config, signals, setupPrimary, runtime } = setup({ health: { path: '/healthz' } });
    const run = start(config, runtime);
    const code = decodeURIComponent(setupPrimary.mock.calls[0]![0].execArgv[1]!);
    expect(code).toContain('{"path":"/healthz"}');
    signals.emit('SIGTERM');
    await expect(run).resolves.toBe(0);
  });

  it('waits until the process with the same PID file stops', async () => {
    const { config, signals, setupPrimary, runtime } = setup();
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', 'handover']);
    await once(other, 'spawn');
    writeFileSync(config.pidfile!, String(other.pid));
    const fork = vi.fn<StartRuntime['fork']>(runtime.fork);
    const run = start(config, { ...runtime, fork });
    await delay(300);
    expect(setupPrimary).toHaveBeenCalledOnce();
    expect(fork).not.toHaveBeenCalled();
    other.kill();
    await vi.waitFor(() => expect(fork).toHaveBeenCalledOnce());
    signals.emit('SIGTERM');
    await expect(run).resolves.toBe(0);
  });

  it('stops while it waits', async () => {
    const { config, signals, runtime } = setup();
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', 'handover']);
    await once(other, 'spawn');
    writeFileSync(config.pidfile!, String(other.pid));
    const run = start(config, runtime);
    await delay(200);
    signals.emit('SIGTERM');
    await expect(run).resolves.toBe(0);
    expect(existsSync(config.pidfile!)).toBe(true);
    other.kill();
  });

  it('writes no PID when the app does not start', async () => {
    const { config, signals, runtime } = setup();
    const fork = () => {
      expect(existsSync(config.pidfile!)).toBe(false);
      throw new Error('no binary');
    };
    await expect(start(config, { ...runtime, fork })).resolves.toBe(1);
    expect(existsSync(config.pidfile!)).toBe(false);
    expect(signals.eventNames()).toEqual([]);
  });

  it('runs without a PID file and an environment file', async () => {
    const { config, signals, setupPrimary, runtime } = setup({
      pidfile: undefined,
      envFile: undefined,
    });
    const run = start(config, runtime);
    await vi.waitFor(() => expect(setupPrimary).toHaveBeenCalled());
    signals.emit('SIGHUP');
    await vi.waitFor(() => expect(runtime.log).toHaveBeenCalled());
    signals.emit('SIGINT');
    await expect(run).resolves.toBe(0);
    expect(setupPrimary.mock.calls[0]![0].execArgv).toHaveLength(2);
  });

  it('gives the Node.js binary to each process', async () => {
    const { config, signals, runtime } = setup({ node: '/app/.node/bin/node' });
    const fork = vi.fn<StartRuntime['fork']>(runtime.fork);
    const run = start(config, { ...runtime, fork });
    await vi.waitFor(() => expect(existsSync(config.pidfile!)).toBe(true));
    signals.emit('SIGTERM');
    await expect(run).resolves.toBe(0);
    expect(fork).toHaveBeenCalledWith('/app/.node/bin/node');
  });

  it('forks with another Node.js binary, then puts the current one back', () => {
    const { execPath } = process;
    const node = join(makeDirectory(), 'node');
    symlinkSync(execPath, node);
    let used = '';
    const fork = vi.spyOn(cluster, 'fork').mockImplementation(() => {
      used = process.execPath;
      return new FakeWorker() as unknown as Worker;
    });
    const runtime = defaultStartRuntime(() => {});
    runtime.fork(node);
    expect(used).toBe(node);
    expect(process.execPath).toBe(execPath);
    expect(() => runtime.fork(`${node}-missing`)).toThrow(/the Node\.js binary cannot run: ENOENT/);
    expect(fork).toHaveBeenCalledOnce();
    vi.restoreAllMocks();
  });

  it('puts the current Node.js binary back when the fork fails', () => {
    const { execPath } = process;
    const node = join(makeDirectory(), 'node');
    symlinkSync(execPath, node);
    vi.spyOn(cluster, 'fork').mockImplementation(() => {
      throw new Error('no memory');
    });
    expect(() => defaultStartRuntime(() => {}).fork(node)).toThrow('no memory');
    expect(process.execPath).toBe(execPath);
    vi.restoreAllMocks();
  });

  it('uses node:cluster and the signals of the process', () => {
    const worker = new FakeWorker() as unknown as Worker;
    const setupPrimary = vi.spyOn(cluster, 'setupPrimary').mockReturnValue();
    const fork = vi.spyOn(cluster, 'fork').mockReturnValue(worker);
    const runtime = defaultStartRuntime(() => {});
    const settings = { exec: 'app.js', args: [], cwd: '/app', execArgv: [] };
    runtime.setupPrimary(settings);
    expect(setupPrimary).toHaveBeenCalledWith(settings);
    expect(runtime.fork()).toBe(worker);
    expect(fork).toHaveBeenCalledOnce();
    expect(runtime.signals).toBe(process);
    vi.restoreAllMocks();
  });
});
