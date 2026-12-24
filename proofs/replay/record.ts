import { vi } from 'vitest';
import { Supervisor } from '../../src/supervisor.js';
import { FakeWorker } from '../../src/test-utils.js';

/** One event for the supervisor, and all that it did before the next one. */
export interface Step {
  event: string;
  effects: string[];
  /** The timers that run after the event, by number, from 0. */
  timers: number[];
}

export interface Trace {
  seed: number;
  workers: number;
  /** The calls of `fork` that threw, by number, from 0. */
  throws: number[];
  /**
   * The results of `locate`, in the order of the calls: `3` is the version 3, `x` an error, and `-` the
   * version in service. `g` before `3` or `x`: the version in service does not exist any more.
   */
  lookups: string[];
  steps: Step[];
}

/** Mulberry32: a small generator of numbers from 0 to 1, always the same for one seed. */
export function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** Each time is different: the time of a timer gives its role. */
const TIMES = { start: 5000, drain: 3000, stop: 2000, retry: 1000, channel: 200 };
const roleOf = (time: number): string =>
  Object.entries(TIMES).find(([, value]) => value === time)?.[0] ?? `unknown ${time}`;

/** A worker that records what the supervisor asks, and does nothing by itself. */
class RecordedWorker extends FakeWorker {
  readonly id: number;
  readonly #record: (effect: string) => void;
  listened = false;
  /** When it listened, on the clock of the fake timers. */
  listeningAt = 0;

  constructor(id: number, add: (effect: string) => void) {
    super();
    this.id = id;
    this.#record = add;
    this.process.kill = (signal) => {
      this.signals.push(signal);
      add(`${signal} ${id}`);
      return true;
    };
  }

  override disconnect(): void {
    super.disconnect();
    this.#record(`disconnect ${this.id}`);
  }
}

/** The effect behind a message of the supervisor. */
function effectOf(message: string, idOf: (pid: string) => number | undefined): string {
  if (message === 'Reload: the new version is in service.') return 'round ok';
  if (message.startsWith('Reload failed, the previous version stays in service: ')) {
    return 'round failed';
  }
  if (
    message.startsWith('Reload failed, a version that started during this reload is in service: ')
  ) {
    return 'round failed replaced';
  }
  if (message.startsWith('The new process did not start: ')) return 'replace failed';
  if (message.startsWith('The app did not start: ')) return 'start failed';
  const [, pid = '', rest = ''] = /^Process (\d+)(.*)$/.exec(message) ?? [];
  if (rest.endsWith(', starting a new one.')) return `crashed ${idOf(pid)}`;
  if (rest.startsWith(': ')) return `error ${idOf(pid)}`;
  return `unknown message ${message}`;
}

/** The microtasks run before the next turn of the event loop, as between two events in Node.js. */
const settle = (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

/** Send a random sequence of events to a real `Supervisor`. The same seed gives the same trace. */
export async function record(seed: number): Promise<Trace> {
  const random = randomFrom(seed);
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
  const trace: Trace = {
    seed,
    workers: 1 + Math.floor(random() * 4),
    throws: [],
    lookups: [],
    steps: [],
  };
  const throwRate = pick([0, 0, 0.05, 0.2]);
  const goneRate = pick([0, 0, 0.2]);
  const crashRate = pick([0.1, 0.5, 1.5]);
  const stopRate = pick([0, 0.05, 0.3]);
  const length = 10 + Math.floor(random() * 60);

  let effects: string[] = [];
  const add = (effect: string): void => void effects.push(effect);
  const all: RecordedWorker[] = [];
  const alive = new Set<RecordedWorker>();
  const timers = new Map<number, { callback: () => void; due: number }>();
  let forks = 0;
  /** The version that the link gives. */
  let link = 0;
  let nextTimer = 0;
  let code: number | undefined;
  let ready = false;

  // The timers of Vitest run all the timers of one instant together. Node.js runs the microtasks
  // between two timers: keep the timers here, to end them one by one.
  vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
  vi.stubGlobal('setTimeout', (callback: () => void, time = 0) => {
    const id = nextTimer;
    nextTimer += 1;
    add(`arm ${id} ${roleOf(time)}`);
    timers.set(id, { callback, due: Date.now() + time });
    return id;
  });
  vi.stubGlobal('clearTimeout', (id: number) => void timers.delete(id));

  const supervisor = new Supervisor({
    locate: (inService) => {
      const gone = inService !== undefined && random() < goneRate;
      if (inService !== undefined && !gone) {
        trace.lookups.push('-');
        return inService;
      }
      if (gone) add(`gone ${inService}`);
      if (random() < 0.7) link += 1;
      const broken = random() < throwRate;
      trace.lookups.push(`${gone ? 'g' : ''}${broken ? 'x' : link}`);
      if (broken) {
        add('locate failed');
        throw new Error('no directory');
      }
      if (!gone) add(`locate ${link}`);
      return String(link);
    },
    fork: (version) => {
      const id = forks;
      forks += 1;
      add(`runs ${id} ${version}`);
      if (random() < throwRate) {
        trace.throws.push(id);
        add(`throw ${id}`);
        throw new Error('fork failed');
      }
      const worker = new RecordedWorker(id, add);
      all.push(worker);
      alive.add(worker);
      add(`fork ${id}`);
      return worker;
    },
    workers: trace.workers,
    startTimeout: TIMES.start,
    drainTimeout: TIMES.drain,
    stopTimeout: TIMES.stop,
    log: (message) =>
      add(effectOf(message, (pid) => all.find((worker) => worker.process.pid === Number(pid))?.id)),
    onReady: () => {
      ready = true;
      add('ready');
    },
    onReload: ({ ok, replaced }) =>
      add(`${ok ? 'reload ok' : 'reload failed'}${replaced ? ' replaced' : ''}`),
  });

  const step = async (event: string, act: () => void): Promise<void> => {
    effects = [];
    const before = code;
    act();
    await settle();
    if (code !== before) add(`end ${code}`);
    trace.steps.push({ event, effects, timers: [...timers.keys()] });
  };
  const nextDue = (): number => Math.min(...[...timers.values()].map(({ due }) => due));

  const actions = {
    listen: (worker: RecordedWorker) =>
      step(`listening ${worker.id}`, () => {
        if (!worker.listened) worker.listeningAt = Date.now();
        worker.listened = true;
        worker.listen();
      }),
    exit: (worker: RecordedWorker) => {
      const early = Date.now() - worker.listeningAt < TIMES.retry;
      return step(`exit ${worker.id} ${early ? 'early' : 'late'}`, () => {
        alive.delete(worker);
        worker.exit(1);
      });
    },
    spawnError: (worker: RecordedWorker) =>
      step(`spawnError ${worker.id}`, () => {
        alive.delete(worker);
        worker.process.pid = undefined;
        worker.emit('error', new Error('spawn EACCES'));
      }),
    childError: (worker: RecordedWorker) =>
      step(`childError ${worker.id}`, () => {
        worker.emit('error', new Error('channel closed'));
      }),
    disconnected: (worker: RecordedWorker) =>
      step(`disconnected ${worker.id}`, () => {
        worker.connected = false;
      }),
    request: () => step('request', () => void supervisor.reload()),
    stop: () => step('stop', () => supervisor.stop()),
    fire: async () => {
      const due = nextDue();
      const [id, { callback }] = [...timers].find(([, timer]) => timer.due === due)!;
      await step(`fire ${id}`, () => {
        vi.setSystemTime(due);
        timers.delete(id);
        callback();
      });
    },
    /** Time passes, and no timer ends. The limit of RETRY_DELAY is a frequent value. */
    wait: () => {
      const time = pick([1, 10, 998, 999, 1000, 1001, Math.floor(random() * 5000)]);
      const possible = Math.min(time, nextDue() - Date.now() - 1);
      if (possible > 0) vi.setSystemTime(Date.now() + possible);
    },
  };

  /** Choose one action, with a weight for each. */
  const act = async (): Promise<void> => {
    // Most of the first starts must succeed: the rest of the trace needs them.
    const failRate = ready ? crashRate : crashRate / 10;
    const choices: [weight: number, action: () => Promise<void> | void][] = [
      [1, actions.request],
      [stopRate, actions.stop],
      [1.5, actions.wait],
    ];
    if (timers.size > 0) choices.push([ready ? 1.5 : 0.15, actions.fire]);
    for (const worker of alive) {
      const signaled = worker.signals.length > 0;
      choices.push(
        [worker.listened ? 0.05 : 5, () => actions.listen(worker)],
        [signaled ? 2 : failRate / (worker.listened ? 2 : 1), () => actions.exit(worker)],
        [0.05, () => actions.childError(worker)],
      );
      if (!worker.listened) choices.push([failRate / 4, () => actions.spawnError(worker)]);
      if (worker.connected) choices.push([0.05, () => actions.disconnected(worker)]);
    }
    let rest = random() * choices.reduce((sum, [weight]) => sum + weight, 0);
    const chosen = choices.find(([weight]) => {
      rest -= weight;
      return rest < 0;
    });
    await chosen?.[1]();
  };

  try {
    await step('run', () => {
      void supervisor.run().then((exitCode) => {
        code = exitCode;
      });
    });
    /* oxlint-disable no-await-in-loop -- one event at a time */
    // After the end of `run()`, a few events are enough.
    for (let index = 0; index < length; index += code === undefined ? 1 : 10) await act();
    if (random() < 0.5) {
      await actions.stop();
      while (alive.size > 0) {
        if (timers.size > 0 && random() < 0.5) await actions.fire();
        else await actions.exit(pick([...alive]));
      }
    }
    /* oxlint-enable no-await-in-loop */
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
  return trace;
}

/** The text that `Replay.lean` reads. */
export const format = ({ seed, workers, throws, lookups, steps }: Trace): string =>
  [
    `T ${seed} ${workers} ${throws.join(',') || '-'} ${lookups.join(',')}`,
    ...steps.map(
      ({ event, effects, timers }) => `S ${event}|${effects.join(';')}|${timers.join(',')}`,
    ),
    '',
  ].join('\n');
