import cluster, { type Worker } from 'node:cluster';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { StartConfig } from './config.js';
import { statusFile } from './pidfile.js';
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
    signals.emit('SIGHUP');
    await vi.waitFor(() =>
      expect(readFileSync(statusFile(config.pidfile!), 'utf8')).toBe('{"ok":true}'),
    );
    signals.emit('SIGTERM');
    await expect(run).resolves.toBe(0);
    expect(existsSync(config.pidfile!)).toBe(false);
    expect(signals.eventNames()).toEqual([]);
    const settings = setupPrimary.mock.calls[0]![0];
    expect(settings).toMatchObject({ exec: config.entry, args: ['--flag'], cwd: config.cwd });
    expect(settings.execArgv[1]).toMatch(/^data:text\/javascript,/);
    expect(settings.execArgv[2]).toBe(`--env-file=${config.envFile}`);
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
