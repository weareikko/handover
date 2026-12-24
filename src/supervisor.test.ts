import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Supervisor, type SupervisorOptions } from './supervisor.js';
import { FakeWorker } from './test-utils.js';

type Behavior = 'listen' | 'crash' | 'silent';

function setup(options: Partial<SupervisorOptions> = {}) {
  const forked: FakeWorker[] = [];
  const behavior = { next: 'listen' as Behavior };
  /** What the link gives, and the version of each process. */
  const link = { version: 'v1' };
  const versions: string[] = [];
  const log = vi.fn<(message: string) => void>();
  const onReady = vi.fn<() => void>();
  const onReload = vi.fn<NonNullable<SupervisorOptions['onReload']>>();
  const supervisor = new Supervisor({
    locate: (inService) => inService ?? link.version,
    fork: (version) => {
      versions.push(version);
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
  return { supervisor, forked, behavior, link, versions, log, onReady, onReload };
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

  it('returns 1 when the app does not start, after the requests of the processes that did', async () => {
    const { supervisor, forked, behavior, log, onReady } = setup({ workers: 2 });
    const run = supervisor.run();
    const ended = vi.fn<() => void>();
    void run.then(ended);
    behavior.next = 'crash';
    await flush();
    expect(log).toHaveBeenCalledWith('The app did not start: the process exited with code 1');
    expect(forked[0]?.connected).toBe(false);
    await flush(2999);
    expect(forked[0]?.signals).toEqual([]);
    expect(ended).not.toHaveBeenCalled();
    await flush(1);
    expect(forked[0]?.signals).toEqual(['SIGTERM']);
    await expect(run).resolves.toBe(1);
    expect(onReady).not.toHaveBeenCalled();
  });

  it('does not wait when the processes of a failed start leave by themselves', async () => {
    const { supervisor, forked, behavior } = setup({ workers: 2 });
    const run = supervisor.run();
    behavior.next = 'crash';
    await flush();
    forked[0]!.exit(0);
    await expect(run).resolves.toBe(1);
    expect(forked[0]?.signals).toEqual([]);
  });

  it('stops at once during the last requests of a failed start', async () => {
    const { supervisor, forked, behavior } = setup({ workers: 2 });
    const run = supervisor.run();
    behavior.next = 'crash';
    await flush();
    supervisor.stop();
    expect(forked[0]?.signals).toEqual(['SIGTERM']);
    await expect(run).resolves.toBe(1);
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

  it('is not ready when it stops just after the last process listens', async () => {
    const { supervisor, forked, behavior, onReady } = setup();
    behavior.next = 'silent';
    const run = supervisor.run();
    forked[0]!.obedient = false;
    forked[0]!.listen();
    supervisor.stop();
    await flush(2000);
    await expect(run).resolves.toBe(0);
    expect(onReady).not.toHaveBeenCalled();
    expect(forked[0]?.signals).toEqual(['SIGTERM', 'SIGKILL']);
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

  it('still stops an old process that has already left the cluster', async () => {
    const { supervisor, forked } = setup();
    void supervisor.run();
    await flush();
    forked[0]!.connected = false;
    const disconnect = vi.spyOn(forked[0]!, 'disconnect');
    await supervisor.reload();
    await flush(3000);
    expect(disconnect).not.toHaveBeenCalled();
    expect(forked[0]?.signals).toEqual(['SIGTERM']);
  });

  it('waits for an old process that finishes its requests when it stops', async () => {
    const { supervisor, forked } = setup();
    const run = supervisor.run();
    const ended = vi.fn<() => void>();
    void run.then(ended);
    await flush();
    forked[0]!.obedient = false;
    await supervisor.reload();
    supervisor.stop();
    await flush(1000);
    expect(forked.map((worker) => worker.signals)).toEqual([['SIGTERM'], ['SIGTERM']]);
    expect(ended).not.toHaveBeenCalled();
    forked[0]!.exit(0);
    await expect(run).resolves.toBe(0);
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

  it('sends SIGTERM once when a stop comes after the drain time', async () => {
    const { supervisor, forked } = setup();
    void supervisor.run();
    await flush();
    forked[0]!.obedient = false;
    await supervisor.reload();
    await flush(3000);
    expect(forked[0]?.signals).toEqual(['SIGTERM']);
    await flush(1500);
    supervisor.stop();
    expect(forked[0]?.signals).toEqual(['SIGTERM']);
    // SIGKILL comes 2 s after the first SIGTERM, and once.
    await flush(499);
    expect(forked[0]?.signals).toEqual(['SIGTERM']);
    await flush(10_000);
    expect(forked[0]?.signals).toEqual(['SIGTERM', 'SIGKILL']);
  });

  it('sends SIGTERM once when a stop comes before the end of the drain time', async () => {
    const { supervisor, forked } = setup();
    void supervisor.run();
    await flush();
    forked[0]!.obedient = false;
    await supervisor.reload();
    await flush(2500);
    supervisor.stop();
    await flush(10_000);
    expect(forked[0]?.signals).toEqual(['SIGTERM', 'SIGKILL']);
  });

  it('gives an old process the time to handle SIGTERM when a stop ends a reload', async () => {
    const { supervisor, forked, behavior } = setup();
    void supervisor.run();
    await flush();
    behavior.next = 'silent';
    void supervisor.reload();
    for (const worker of forked) worker.obedient = false;
    forked[1]!.listen();
    supervisor.stop();
    await flush(199);
    expect(forked.map((worker) => worker.signals)).toEqual([['SIGTERM'], ['SIGTERM']]);
    expect(forked.map((worker) => worker.connected)).toEqual([true, true]);
    await flush(1);
    expect(forked.map((worker) => worker.connected)).toEqual([false, false]);
    await flush(10_000);
    expect(forked.map((worker) => worker.signals.length)).toEqual([2, 2]);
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
    // It can have requests: it leaves as an old process does.
    expect(forked[3]?.connected).toBe(false);
    expect(forked[3]?.signals).toEqual([]);
    await flush(3000);
    expect(forked[3]?.signals).toEqual(['SIGTERM']);
    expect(forked[2]?.signals).toEqual([]);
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

  it('gives only the last result when a broken version is replaced during its reload', async () => {
    const { supervisor, forked, behavior, onReload } = setup();
    void supervisor.run();
    await flush();
    behavior.next = 'crash';
    const reload = supervisor.reload();
    behavior.next = 'listen';
    await supervisor.reload();
    await reload;
    expect(forked).toHaveLength(3);
    expect(onReload.mock.calls).toEqual([[{ ok: true }]]);
    expect(forked[0]?.connected).toBe(false);
  });

  it('says that a newer version is in service when only the last round fails', async () => {
    const { supervisor, forked, behavior, log, onReload } = setup();
    void supervisor.run();
    await flush();
    behavior.next = 'silent';
    const reload = supervisor.reload();
    await supervisor.reload();
    behavior.next = 'crash';
    forked[1]!.listen();
    await reload;
    expect(forked[0]?.connected).toBe(false);
    expect(forked[1]?.connected).toBe(true);
    expect(onReload.mock.calls).toEqual([
      [{ ok: false, error: 'the process exited with code 1', replaced: true }],
    ]);
    expect(log).toHaveBeenLastCalledWith(
      'Reload failed, a version that started during this reload is in service: the process exited with code 1',
    );
  });

  it('says that a process that crashed during the reload is replaced', async () => {
    const { supervisor, forked, behavior, onReload } = setup({ workers: 2 });
    void supervisor.run();
    await flush(5000);
    behavior.next = 'silent';
    const reload = supervisor.reload();
    behavior.next = 'listen';
    forked[0]!.exit(1);
    await flush();
    forked[2]!.exit(1);
    await reload;
    expect(onReload).toHaveBeenCalledWith(expect.objectContaining({ ok: false, replaced: true }));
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

  it('does not give up while a reload can still replace the last process', async () => {
    const { supervisor, forked, behavior, onReload } = setup();
    const run = supervisor.run();
    await flush(5000);
    behavior.next = 'silent';
    const reload = supervisor.reload();
    behavior.next = 'crash';
    forked[0]!.exit(1);
    await flush();
    expect(forked).toHaveLength(3);
    forked[1]!.listen();
    await reload;
    await flush(2000);
    expect(onReload).toHaveBeenCalledWith({ ok: true });
    expect(forked).toHaveLength(3);
    expect(forked[1]?.signals).toEqual([]);
    supervisor.stop();
    await expect(run).resolves.toBe(0);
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

  it('does not give up while another replacement starts', async () => {
    const { supervisor, forked, behavior } = setup({ workers: 2 });
    const run = supervisor.run();
    await flush(5000);
    behavior.next = 'silent';
    forked[0]!.exit(1);
    forked[1]!.exit(1);
    await flush();
    expect(forked).toHaveLength(4);
    forked[2]!.exit(1);
    await flush();
    forked[3]!.listen();
    behavior.next = 'listen';
    await flush(1000);
    expect(forked).toHaveLength(5);
    expect(forked[3]?.signals).toEqual([]);
    expect(forked[4]?.signals).toEqual([]);
    supervisor.stop();
    await expect(run).resolves.toBe(0);
  });

  it('returns 1 when the last of several replacements does not start', async () => {
    const { supervisor, forked, behavior } = setup({ workers: 2 });
    const run = supervisor.run();
    await flush(5000);
    behavior.next = 'silent';
    forked[0]!.exit(1);
    forked[1]!.exit(1);
    await flush();
    forked[2]!.exit(1);
    await flush();
    forked[3]!.exit(1);
    await expect(run).resolves.toBe(1);
  });

  /** The process 1 starts for a crash, then the process 2 of a reload goes in service, and crashes. */
  async function lateReplacement() {
    const context = setup();
    const { supervisor, forked, behavior } = context;
    void supervisor.run();
    await flush(5000);
    behavior.next = 'silent';
    forked[0]!.exit(1);
    behavior.next = 'listen';
    await supervisor.reload();
    forked[2]!.exit(1);
    forked[1]!.listen();
    await flush();
    return context;
  }

  it('keeps a late replacement in service until the last version starts again', async () => {
    const { forked, behavior } = await lateReplacement();
    expect(forked[1]?.connected).toBe(true);
    behavior.next = 'crash';
    await flush(1000);
    expect(forked).toHaveLength(4);
    expect(forked[1]?.connected).toBe(true);
    behavior.next = 'listen';
    await flush(1000);
    expect(forked).toHaveLength(5);
    expect(forked[4]?.connected).toBe(true);
    expect(forked[1]?.connected).toBe(false);
    expect(forked[1]?.signals).toEqual([]);
    await flush(3000);
    expect(forked[1]?.signals).toEqual(['SIGTERM']);
  });

  it('starts one process for a late replacement that stops', async () => {
    const { forked } = await lateReplacement();
    forked[1]!.exit(1);
    await flush(10_000);
    expect(forked).toHaveLength(4);
    expect(forked[3]?.connected).toBe(true);
  });

  it('retires a late replacement at the next reload', async () => {
    const { supervisor, forked } = await lateReplacement();
    await supervisor.reload();
    expect(forked[1]?.connected).toBe(false);
    await flush(10_000);
    expect(forked).toHaveLength(4);
    expect(forked[3]?.connected).toBe(true);
  });

  it('finds the version once for each start of all the processes', async () => {
    const found = ['v1', 'v2', 'v3'];
    const locate = vi.fn<SupervisorOptions['locate']>(() => found.shift()!);
    const { supervisor, versions } = setup({ workers: 2, locate });
    void supervisor.run();
    await flush();
    void supervisor.reload();
    await supervisor.reload();
    await flush();
    expect(versions).toEqual(['v1', 'v1', 'v2', 'v2', 'v3', 'v3']);
    expect(locate.mock.calls).toEqual([[], [], []]);
  });

  it('replaces a process with the version in service, whatever the link is now', async () => {
    const { supervisor, forked, behavior, link, versions, onReload } = setup({ workers: 2 });
    void supervisor.run();
    await flush(5000);
    link.version = 'v2';
    forked[0]!.exit(1);
    await flush();
    behavior.next = 'silent';
    const refused = supervisor.reload();
    // During the reload that will fail, then after it.
    behavior.next = 'listen';
    forked[1]!.exit(1);
    forked[3]!.exit(1);
    await refused;
    expect(onReload).toHaveBeenLastCalledWith(expect.objectContaining({ ok: false }));
    await flush(5000);
    forked[2]!.exit(1);
    await flush();
    expect(versions).toEqual(['v1', 'v1', 'v1', 'v2', 'v1', 'v1']);
    await supervisor.reload();
    await flush(5000);
    forked[6]!.exit(1);
    await flush();
    expect(versions.slice(6)).toEqual(['v2', 'v2', 'v2']);
  });

  it('refuses a reload when it finds no version', async () => {
    const locate = vi.fn<SupervisorOptions['locate']>((inService) => inService ?? 'v1');
    const { supervisor, forked, versions, onReload } = setup({ locate });
    void supervisor.run();
    await flush(5000);
    locate.mockImplementationOnce(() => {
      throw new Error('no directory');
    });
    await supervisor.reload();
    expect(onReload).toHaveBeenCalledWith({ ok: false, error: 'no directory' });
    expect(forked[0]?.connected).toBe(true);
    forked[0]!.exit(1);
    await flush();
    expect(versions).toEqual(['v1', 'v1']);
  });

  it('returns 1 when it finds no version at the start', async () => {
    const locate = () => {
      throw new Error('no directory');
    };
    const { supervisor, forked, log } = setup({ locate });
    await expect(supervisor.run()).resolves.toBe(1);
    expect(forked).toEqual([]);
    expect(log).toHaveBeenCalledWith('The app did not start: no directory');
  });

  it('tries again when it finds no version for a replacement', async () => {
    const locate = vi.fn<SupervisorOptions['locate']>((inService) => inService ?? 'v1');
    const { supervisor, forked, versions } = setup({ workers: 2, locate });
    void supervisor.run();
    await flush(5000);
    locate.mockImplementationOnce(() => {
      throw new Error('no directory');
    });
    forked[0]!.exit(1);
    await flush();
    expect(forked).toHaveLength(2);
    await flush(1000);
    expect(versions).toEqual(['v1', 'v1', 'v1']);
    expect(locate).toHaveBeenLastCalledWith('v1');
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
