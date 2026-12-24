import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Supervisor, type SupervisorOptions } from './supervisor.js';
import { FakeWorker } from './test-utils.js';

type Behavior = 'listen' | 'crash' | 'silent';

function setup(options: Partial<SupervisorOptions> = {}) {
  const forked: FakeWorker[] = [];
  const behavior = { next: 'listen' as Behavior };
  const log = vi.fn<(message: string) => void>();
  const onReady = vi.fn<() => void>();
  const onReload = vi.fn<NonNullable<SupervisorOptions['onReload']>>();
  const supervisor = new Supervisor({
    fork: () => {
      const worker = new FakeWorker();
      const mode = behavior.next;
      forked.push(worker);
      queueMicrotask(() => {
        if (mode === 'listen') worker.listen();
        if (mode === 'crash') worker.exit(1);
      });
      return worker;
    },
    workers: 1,
    startTimeout: 5000,
    drainTimeout: 3000,
    stopTimeout: 2000,
    log,
    onReady,
    onReload,
    ...options,
  });
  return { supervisor, forked, behavior, log, onReady, onReload };
}

const flush = (time = 0) => vi.advanceTimersByTimeAsync(time);

describe('Supervisor', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts the processes, then stops them with SIGTERM', async () => {
    const { supervisor, forked, onReady } = setup({ workers: 2 });
    const run = supervisor.run();
    await flush();
    expect(forked).toHaveLength(2);
    expect(onReady).toHaveBeenCalledOnce();
    supervisor.stop();
    supervisor.stop();
    await expect(run).resolves.toBe(0);
    expect(forked.map((worker) => worker.signals)).toEqual([['SIGTERM'], ['SIGTERM']]);
  });

  it('returns 1 when the app does not start, and stops the processes that did', async () => {
    const { supervisor, forked, behavior, log, onReady } = setup({ workers: 2 });
    const run = supervisor.run();
    behavior.next = 'crash';
    await flush();
    await expect(run).resolves.toBe(1);
    expect(forked[0]?.signals).toEqual(['SIGTERM']);
    expect(onReady).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith('The app did not start: the process exited with code 1');
  });

  it('kills a process that never listens', async () => {
    const { supervisor, forked, behavior, log } = setup();
    behavior.next = 'silent';
    const run = supervisor.run();
    await flush(5000);
    await expect(run).resolves.toBe(1);
    expect(forked[0]?.signals).toEqual(['SIGKILL']);
    expect(log).toHaveBeenCalledWith('The app did not start: it does not listen after 5 s');
  });

  it('says why a process is not healthy', async () => {
    const { supervisor, forked, behavior, log } = setup({ health: '/healthz' });
    behavior.next = 'silent';
    const run = supervisor.run();
    for (const message of [
      'a message of the app',
      null,
      { handover: 1 },
      { handover: 'status 500' },
    ]) {
      forked[0]!.emit('message', message);
    }
    await flush(5000);
    await expect(run).resolves.toBe(1);
    expect(log).toHaveBeenCalledWith(
      'The app did not start: no good answer on /healthz after 5 s (status 500)',
    );
  });

  it('stops during the start', async () => {
    const { supervisor, forked, behavior, onReady } = setup({ workers: 2 });
    behavior.next = 'silent';
    const run = supervisor.run();
    supervisor.stop();
    await expect(run).resolves.toBe(0);
    expect(forked).toHaveLength(1);
    expect(onReady).not.toHaveBeenCalled();
  });

  it('starts no other process when it stops between two starts', async () => {
    const { supervisor, forked, behavior } = setup({ workers: 2 });
    behavior.next = 'silent';
    const run = supervisor.run();
    forked[0]!.obedient = false;
    forked[0]!.listen();
    supervisor.stop();
    await flush(2000);
    await expect(run).resolves.toBe(0);
    expect(forked).toHaveLength(1);
    expect(forked[0]?.signals).toContain('SIGKILL');
  });

  it('puts the new process in service before it retires the old one', async () => {
    const { supervisor, forked, onReload } = setup();
    const run = supervisor.run();
    await flush();
    await supervisor.reload();
    const [old, fresh] = forked;
    expect(onReload).toHaveBeenCalledWith({ ok: true });
    expect(old?.connected).toBe(false);
    expect(old?.signals).toEqual([]);
    await flush(3000);
    expect(old?.signals).toEqual(['SIGTERM']);
    expect(fresh?.signals).toEqual([]);
    supervisor.stop();
    await expect(run).resolves.toBe(0);
  });

  it('sends no signal to an old process that leaves by itself', async () => {
    const { supervisor, forked } = setup();
    void supervisor.run();
    await flush();
    await supervisor.reload();
    forked[0]!.exit(0);
    await flush(10_000);
    expect(forked[0]?.signals).toEqual([]);
    expect(forked).toHaveLength(2);
  });

  it('closes the channel of a process that does not leave at once', async () => {
    const { supervisor, forked } = setup();
    const run = supervisor.run();
    await flush();
    forked[0]!.obedient = false;
    supervisor.stop();
    expect(forked[0]?.connected).toBe(true);
    await flush(200);
    expect(forked[0]?.connected).toBe(false);
    forked[0]!.exit(0);
    await expect(run).resolves.toBe(0);
    expect(forked[0]?.signals).toEqual(['SIGTERM']);
  });

  it('kills an old process that ignores SIGTERM', async () => {
    const { supervisor, forked } = setup();
    void supervisor.run();
    await flush();
    forked[0]!.obedient = false;
    await supervisor.reload();
    await flush(5000);
    expect(forked[0]?.signals).toEqual(['SIGTERM', 'SIGKILL']);
  });

  it('keeps the old process when the new version does not start', async () => {
    const { supervisor, forked, behavior, onReload } = setup();
    void supervisor.run();
    await flush();
    behavior.next = 'crash';
    await supervisor.reload();
    expect(onReload).toHaveBeenCalledWith({ ok: false, error: 'the process exited with code 1' });
    await flush(10_000);
    expect(forked[0]?.connected).toBe(true);
    expect(forked[0]?.signals).toEqual([]);
  });

  it('refuses a new version when one of its processes stops before the others listen', async () => {
    const { supervisor, forked, behavior, onReload } = setup({ workers: 2 });
    void supervisor.run();
    await flush();
    behavior.next = 'silent';
    const reload = supervisor.reload();
    forked[2]!.listen();
    await flush();
    forked[2]!.exit(1);
    forked[3]!.listen();
    await reload;
    expect(onReload).toHaveBeenCalledWith({
      ok: false,
      error: 'a process stopped just after its start',
    });
    expect(forked[3]?.signals).toEqual(['SIGTERM']);
  });

  it('starts one more round for a reload asked during a reload', async () => {
    const { supervisor, forked, onReload } = setup();
    void supervisor.run();
    await flush();
    const first = supervisor.reload();
    await supervisor.reload();
    await supervisor.reload();
    await first;
    expect(forked).toHaveLength(3);
    expect(onReload).toHaveBeenCalledOnce();
  });

  it('reloads after the start when the reload came too early', async () => {
    const { supervisor, forked, onReload } = setup();
    void supervisor.run();
    await supervisor.reload();
    await flush();
    expect(forked).toHaveLength(2);
    expect(onReload).toHaveBeenCalledOnce();
  });

  it('ignores a reload once it stops, and reports nothing when it stops during one', async () => {
    const { supervisor, behavior, forked, onReload } = setup();
    const run = supervisor.run();
    await flush();
    behavior.next = 'silent';
    const reload = supervisor.reload();
    supervisor.stop();
    await reload;
    await supervisor.reload();
    await expect(run).resolves.toBe(0);
    expect(forked).toHaveLength(2);
    expect(onReload).not.toHaveBeenCalled();
  });

  it('replaces a process that stops by itself', async () => {
    const { supervisor, forked, log } = setup();
    void supervisor.run();
    await flush(5000);
    forked[0]!.exit(null, 'SIGKILL');
    await flush();
    expect(forked).toHaveLength(2);
    expect(log).toHaveBeenCalledWith(
      `Process ${forked[0]?.process.pid} exited with signal SIGKILL, starting a new one.`,
    );
  });

  it('waits before it replaces a process that stops just after its start', async () => {
    const { supervisor, forked } = setup();
    void supervisor.run();
    await flush();
    forked[0]!.exit(1);
    await flush(900);
    expect(forked).toHaveLength(1);
    await flush(100);
    expect(forked).toHaveLength(2);
  });

  it('returns 1 when the last process cannot be replaced', async () => {
    const { supervisor, forked, behavior } = setup();
    const run = supervisor.run();
    await flush(5000);
    behavior.next = 'crash';
    forked[0]!.exit(1);
    await expect(run).resolves.toBe(1);
  });

  it('tries again while other processes serve the app', async () => {
    const { supervisor, forked, behavior } = setup({ workers: 2 });
    void supervisor.run();
    await flush(5000);
    behavior.next = 'crash';
    forked[0]!.exit(1);
    await flush();
    behavior.next = 'listen';
    await flush(1000);
    expect(forked).toHaveLength(4);
    supervisor.stop();
    expect(forked[3]?.signals).toEqual(['SIGTERM']);
  });

  it('retires a replacement that arrives after a reload', async () => {
    const { supervisor, forked, behavior } = setup();
    void supervisor.run();
    await flush(5000);
    behavior.next = 'silent';
    forked[0]!.exit(1);
    behavior.next = 'listen';
    await supervisor.reload();
    forked[1]!.listen();
    await flush();
    expect(forked[1]?.connected).toBe(false);
    expect(forked[2]?.connected).toBe(true);
  });

  it('stops while it replaces a process', async () => {
    const { supervisor, forked, behavior } = setup();
    const run = supervisor.run();
    await flush(5000);
    behavior.next = 'silent';
    forked[0]!.exit(1);
    supervisor.stop();
    await expect(run).resolves.toBe(0);
    await flush();
    expect(forked).toHaveLength(2);
  });

  it('keeps the old process when the system cannot run the new one', async () => {
    const { supervisor, forked, behavior, onReload } = setup();
    const run = supervisor.run();
    await flush();
    behavior.next = 'silent';
    const reload = supervisor.reload();
    forked[1]!.process.pid = undefined;
    forked[1]!.emit('error', new Error('spawn EACCES'));
    await reload;
    expect(onReload).toHaveBeenCalledWith({ ok: false, error: 'spawn EACCES' });
    expect(forked[0]?.signals).toEqual([]);
    supervisor.stop();
    await expect(run).resolves.toBe(0);
  });

  it('stops when the system cannot run the process that starts', async () => {
    const { supervisor, forked, behavior } = setup();
    behavior.next = 'silent';
    const run = supervisor.run();
    forked[0]!.process.pid = undefined;
    forked[0]!.obedient = false;
    supervisor.stop();
    forked[0]!.emit('error', new Error('spawn EACCES'));
    await expect(run).resolves.toBe(0);
  });

  it('logs the errors of a process', async () => {
    const { supervisor, forked, log } = setup();
    void supervisor.run();
    await flush();
    forked[0]!.emit('error', new Error('channel closed'));
    expect(log).toHaveBeenCalledWith(`Process ${forked[0]?.process.pid}: channel closed`);
  });
});
