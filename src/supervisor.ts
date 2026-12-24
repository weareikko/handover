import { errorMessage } from './errors.js';

/** The part of a `node:cluster` worker that the supervisor uses. */
export interface WorkerLike {
  readonly process: { readonly pid?: number; kill(signal: NodeJS.Signals): boolean };
  isConnected(): boolean;
  disconnect(): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  once(event: 'listening', listener: () => void): unknown;
  once(event: 'exit', listener: (code: number | null, signal: string | null) => void): unknown;
}

export interface ReloadResult {
  ok: boolean;
  /** Why the new version did not start. */
  error?: string;
  /**
   * After a failure: a version that started during this reload is in service, not only the
   * previous one. An earlier round succeeded, or a process stopped and a new one took its place.
   */
  replaced?: boolean;
}

export interface SupervisorOptions {
  /**
   * Find the current version of the code: once for the first start, and for each round of a reload.
   * `inService`: find the code for a process that stopped. It is this version while it exists.
   */
  locate: (inService?: string) => string;
  /** Start one app process, from this version of the code. */
  fork: (version: string) => WorkerLike;
  /** Number of app processes. */
  workers: number;
  /** The path of the health check. A process then sends `listening` only after a good answer. */
  health?: string;
  /** Time for a new process to listen, in milliseconds. */
  startTimeout: number;
  /** Time for an old process to finish its requests before SIGTERM, in milliseconds. */
  drainTimeout: number;
  /** Time between SIGTERM and SIGKILL, in milliseconds. */
  stopTimeout: number;
  log: (message: string) => void;
  onReady?: () => void;
  onReload?: (result: ReloadResult) => void;
}

/** Wait before a new try when a process fails or stops just after its start. */
const RETRY_DELAY = 1000;

/** Time for an app to handle SIGTERM before its channel closes. */
const DISCONNECT_DELAY = 200;

const delay = (time: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, time);
  });

/** Keeps the app processes alive, and replaces them without a gap on `reload()`. */
export class Supervisor {
  readonly #options: SupervisorOptions;
  /** The processes in service. */
  #active = new Set<WorkerLike>();
  /**
   * The processes in service that started before the last reload, perhaps with old code. They serve
   * the app while processes are missing, and leave when the last code starts again.
   */
  readonly #standIns = new Set<WorkerLike>();
  /** The processes that do not listen yet. */
  readonly #starting = new Set<WorkerLike>();
  /** Every live process: starting, in service, or finishing its requests. */
  readonly #alive = new Set<WorkerLike>();
  /** The processes that got SIGTERM: each one gets it once. */
  readonly #terminated = new WeakSet<WorkerLike>();
  readonly #done = Promise.withResolvers<number>();
  /** The version of the last start that succeeded: a replacement runs it. */
  #version: string | undefined;
  #generation = 0;
  #ready = false;
  #reloading = false;
  #pending = false;
  #stopping = false;
  /** Set when no process starts any more: `run()` ends with the last process. */
  #exitCode: number | undefined;

  constructor(options: SupervisorOptions) {
    this.#options = options;
  }

  /** Start the app. Resolves with the exit code once every process has stopped. */
  async run(): Promise<number> {
    try {
      const version = this.#options.locate();
      this.#active = await this.#startAll(version);
      this.#version = version;
    } catch (error) {
      if (!this.#stopping) {
        this.#options.log(`The app did not start: ${errorMessage(error)}`);
        // The processes that listened finish their requests: see `#startAll()`.
        this.#exitCode = 1;
        this.#finishWhenEmpty();
      }
      return this.#done.promise;
    }
    if (!this.#stopping) {
      this.#ready = true;
      this.#options.onReady?.();
      if (this.#pending) await this.reload();
    }
    return this.#done.promise;
  }

  /**
   * Start the current code, then retire the previous processes. When the new
   * code does not start, the previous processes stay in service. A call during
   * a reload starts one more round, so that the last code always wins.
   */
  async reload(): Promise<void> {
    if (this.#stopping) return;
    this.#pending = true;
    if (this.#reloading || !this.#ready) return;
    this.#reloading = true;
    const before = new Set(this.#active);
    let result: ReloadResult = { ok: false };
    while (this.#pending && !this.#stopping) {
      this.#pending = false;
      // oxlint-disable-next-line no-await-in-loop -- one round at a time
      result = await this.#replaceAll(before);
    }
    this.#reloading = false;
    if (!this.#stopping) this.#options.onReload?.(result);
  }

  /** Stop every process with SIGTERM, then SIGKILL after `stopTimeout`. */
  stop(exitCode = 0): void {
    if (this.#stopping) return;
    this.#stopping = true;
    this.#exitCode ??= exitCode;
    for (const worker of this.#alive) this.#terminate(worker);
    this.#finishWhenEmpty();
  }

  /** One round. `before`: the processes in service at the start of the reload. */
  async #replaceAll(before: Set<WorkerLike>): Promise<ReloadResult> {
    try {
      const version = this.#options.locate();
      const fresh = await this.#startAll(version);
      const previous = this.#active;
      this.#active = fresh;
      this.#version = version;
      this.#standIns.clear();
      this.#generation += 1;
      for (const worker of previous) this.#retire(worker);
      this.#options.log('Reload: the new version is in service.');
      return { ok: true };
    } catch (error) {
      const message = errorMessage(error);
      const replaced = [...this.#active].some((worker) => !before.has(worker));
      const inService = replaced
        ? 'a version that started during this reload is in service'
        : 'the previous version stays in service';
      this.#options.log(`Reload failed, ${inService}: ${message}`);
      return replaced ? { ok: false, error: message, replaced } : { ok: false, error: message };
    }
  }

  async #startAll(version: string): Promise<Set<WorkerLike>> {
    const workers: WorkerLike[] = [];
    try {
      while (workers.length < this.#options.workers) {
        // oxlint-disable-next-line no-await-in-loop -- a broken version stops at its first process
        workers.push(await this.#start(version));
      }
      if (!workers.every((worker) => this.#alive.has(worker))) {
        throw new Error('a process stopped just after its start');
      }
      return new Set(workers);
    } catch (error) {
      // These processes listened: they can have requests.
      for (const worker of workers) this.#retire(worker);
      throw error;
    }
  }

  #start(version: string): Promise<WorkerLike> {
    const { fork, health, log, startTimeout } = this.#options;
    const started = Promise.withResolvers<WorkerLike>();
    if (this.#stopping) {
      started.reject(new Error('the supervisor is stopping'));
      return started.promise;
    }

    const worker = fork(version);
    let listeningAt = 0;
    let state = 'no server listens';
    this.#alive.add(worker);
    this.#starting.add(worker);
    const timer = setTimeout(() => {
      this.#starting.delete(worker);
      const time = `${startTimeout / 1000} s`;
      const reason = health
        ? `no good answer on ${health} after ${time} (${state})`
        : `it does not listen after ${time}`;
      started.reject(new Error(reason));
      worker.process.kill('SIGKILL');
    }, startTimeout);

    worker.on('error', (error) => {
      if (worker.process.pid !== undefined) {
        log(`Process ${worker.process.pid}: ${error.message}`);
        return;
      }
      // The system could not run the binary: there is no process, and no `exit` event will come.
      clearTimeout(timer);
      this.#starting.delete(worker);
      this.#alive.delete(worker);
      started.reject(error);
      this.#finishWhenEmpty();
    });
    // The health check runs in the process, which says why it is not ready: see `health.ts`.
    worker.on('message', (message) => {
      const report = (message as { handover?: unknown } | null)?.handover;
      if (typeof report === 'string') state = report;
    });
    worker.once('listening', () => {
      clearTimeout(timer);
      this.#starting.delete(worker);
      listeningAt = Date.now();
      started.resolve(worker);
    });
    worker.once('exit', (code, signal) => {
      clearTimeout(timer);
      this.#starting.delete(worker);
      this.#alive.delete(worker);
      const reason = signal ? `signal ${signal}` : `code ${code}`;
      started.reject(new Error(`the process exited with ${reason}`));
      this.#finishWhenEmpty();
      const wasActive = this.#active.delete(worker);
      const stoodIn = this.#standIns.delete(worker);
      if (wasActive && !this.#stopping) {
        log(`Process ${worker.process.pid} exited with ${reason}, starting a new one.`);
        // The process that a stand-in waits for already has its own `#replaceOne()`.
        if (!stoodIn) void this.#replaceOne(Date.now() - listeningAt < RETRY_DELAY);
      }
    });
    return started.promise;
  }

  /** Replace a process that stopped by itself, unless a reload replaces them all. */
  async #replaceOne(wait: boolean): Promise<void> {
    const generation = this.#generation;
    if (wait) await delay(RETRY_DELAY);
    while (!this.#stopping && generation === this.#generation) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- retry until it starts
        const worker = await this.#start(this.#options.locate(this.#version));
        this.#putInService(worker, generation);
        return;
      } catch (error) {
        if (this.#stopping) return;
        this.#options.log(`The new process did not start: ${errorMessage(error)}`);
        // Nothing serves the app any more, and nothing can soon: let the process manager start again.
        if (this.#active.size === 0 && this.#starting.size === 0) {
          this.stop(1);
          return;
        }
        // oxlint-disable-next-line no-await-in-loop -- wait between two tries
        await delay(RETRY_DELAY);
      }
    }
  }

  /** `generation`: the last reload when this replacement started. */
  #putInService(worker: WorkerLike, generation: number): void {
    const { workers } = this.#options;
    if (generation === this.#generation) {
      this.#active.add(worker);
      const [standIn] = this.#standIns;
      if (!standIn || this.#active.size <= workers) return;
      this.#active.delete(standIn);
      this.#standIns.delete(standIn);
      this.#retire(standIn);
    } else if (this.#active.size < workers) {
      this.#active.add(worker);
      this.#standIns.add(worker);
    } else {
      this.#retire(worker);
    }
  }

  /**
   * `disconnect()` first takes the process out of the distribution of the
   * connections. An immediate SIGTERM would lose a connection that is already on
   * its way to the process: its request would never get an answer.
   */
  #retire(worker: WorkerLike): void {
    if (!this.#alive.has(worker) || this.#terminated.has(worker)) return;
    if (worker.isConnected()) worker.disconnect();
    const timer = setTimeout(() => this.#terminate(worker), this.#options.drainTimeout);
    worker.once('exit', () => clearTimeout(timer));
  }

  #terminate(worker: WorkerLike): void {
    if (this.#terminated.has(worker)) return;
    this.#terminated.add(worker);
    worker.process.kill('SIGTERM');
    // The channel of the cluster keeps the process alive: an app that waits until it has nothing
    // left to do, and does not call `process.exit()`, leaves only when this channel closes. The app
    // must get the signal first: `disconnect()` closes its servers before its own handler does.
    const channel = setTimeout(() => {
      if (worker.isConnected()) worker.disconnect();
    }, DISCONNECT_DELAY);
    worker.once('exit', () => clearTimeout(channel));
    const timer = setTimeout(() => worker.process.kill('SIGKILL'), this.#options.stopTimeout);
    worker.once('exit', () => clearTimeout(timer));
  }

  #finishWhenEmpty(): void {
    if (this.#exitCode !== undefined && this.#alive.size === 0) this.#done.resolve(this.#exitCode);
  }
}
