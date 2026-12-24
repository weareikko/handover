import cluster from 'node:cluster';
import { accessSync, constants } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import type { StartConfig } from './config.js';
import { errorMessage } from './errors.js';
import { now, removePid, runningApp, writePid, writeStatus } from './pidfile.js';
import { preload } from './preload.js';
import { Supervisor, type WorkerLike } from './supervisor.js';

export interface StartRuntime {
  log: (message: string) => void;
  setupPrimary: (settings: {
    exec: string;
    args: string[];
    cwd: string;
    execArgv: string[];
  }) => void;
  /** Start one app process, with the Node.js binary `node` or the current one. */
  fork: (node?: string) => WorkerLike;
  /** Receives SIGHUP, SIGTERM and SIGINT. */
  signals: Pick<NodeJS.EventEmitter, 'on' | 'off'>;
}

/**
 * `cluster.setupPrimary()` has no option for the Node.js binary. `cluster.fork()`
 * calls `child_process.fork()`, which reads `process.execPath` at each call: change
 * it for the time of this synchronous call.
 */
function forkWith(node: string | undefined): WorkerLike {
  if (node === undefined) return cluster.fork();
  try {
    accessSync(node, constants.X_OK);
  } catch (error) {
    throw new Error(`the Node.js binary cannot run: ${errorMessage(error)}`, { cause: error });
  }
  const { execPath } = process;
  process.execPath = node;
  try {
    return cluster.fork();
  } finally {
    process.execPath = execPath;
  }
}

export const defaultStartRuntime = (log: StartRuntime['log']): StartRuntime => ({
  log,
  setupPrimary: (settings) => cluster.setupPrimary(settings),
  fork: forkWith,
  signals: process,
});

/** Between two looks at the process that this one replaces. */
const POLL_INTERVAL = 100;

/** Run the app until SIGTERM or SIGINT, and reload it on SIGHUP. Returns the exit code. */
export async function start(config: StartConfig, runtime: StartRuntime): Promise<number> {
  const { pidfile } = config;
  // The app processes read these arguments at each start: `--env-file` gives them the current file.
  const execArgv = ['--import', preload(config.health)];
  if (config.envFile) execArgv.push(`--env-file=${config.envFile}`);
  runtime.setupPrimary({ exec: config.entry, args: config.args, cwd: config.cwd, execArgv });

  let requestedAt = now();
  const supervisor = new Supervisor({
    fork: () => runtime.fork(config.node),
    workers: config.workers,
    health: config.health?.path,
    startTimeout: config.startTimeout,
    drainTimeout: config.drainTimeout,
    stopTimeout: config.stopTimeout,
    log: runtime.log,
    onReady: () => {
      if (pidfile) writePid(pidfile);
    },
    onReload: (result) => {
      if (pidfile) writeStatus(pidfile, result, requestedAt);
    },
  });

  let stopped = false;
  const reload = (): void => {
    requestedAt = now();
    void supervisor.reload();
  };
  const stop = (): void => {
    stopped = true;
    supervisor.stop();
  };
  runtime.signals.on('SIGHUP', reload);
  runtime.signals.on('SIGTERM', stop);
  runtime.signals.on('SIGINT', stop);
  try {
    // A process manager that changes the command of a service can start the new process before it
    // stops the old one. The port is taken: wait, then start at once.
    const other = pidfile ? runningApp(pidfile) : undefined;
    if (other !== undefined && other !== process.pid) {
      runtime.log(`Process ${other} runs with the same PID file: wait until it stops.`);
      // oxlint-disable-next-line no-await-in-loop, no-unmodified-loop-condition -- changed by a signal
      while (!stopped && runningApp(pidfile!) === other) await delay(POLL_INTERVAL);
    }
    return await supervisor.run();
  } finally {
    if (pidfile) removePid(pidfile);
    runtime.signals.off('SIGHUP', reload);
    runtime.signals.off('SIGTERM', stop);
    runtime.signals.off('SIGINT', stop);
  }
}
