import cluster from 'node:cluster';
import { accessSync, constants } from 'node:fs';
import type { StartConfig } from './config.js';
import { errorMessage } from './errors.js';
import { removePid, writePid, writeStatus } from './pidfile.js';
import { PRELOAD } from './preload.js';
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

/** Run the app until SIGTERM or SIGINT, and reload it on SIGHUP. Returns the exit code. */
export async function start(config: StartConfig, runtime: StartRuntime): Promise<number> {
  const { pidfile } = config;
  // The app processes read these arguments at each start: `--env-file` gives them the current file.
  const execArgv = ['--import', PRELOAD];
  if (config.envFile) execArgv.push(`--env-file=${config.envFile}`);
  runtime.setupPrimary({ exec: config.entry, args: config.args, cwd: config.cwd, execArgv });

  const supervisor = new Supervisor({
    fork: () => runtime.fork(config.node),
    workers: config.workers,
    startTimeout: config.startTimeout,
    drainTimeout: config.drainTimeout,
    stopTimeout: config.stopTimeout,
    log: runtime.log,
    onReady: () => {
      if (pidfile) writePid(pidfile);
    },
    onReload: (result) => {
      if (pidfile) writeStatus(pidfile, result);
    },
  });

  const reload = (): void => void supervisor.reload();
  const stop = (): void => supervisor.stop();
  runtime.signals.on('SIGHUP', reload);
  runtime.signals.on('SIGTERM', stop);
  runtime.signals.on('SIGINT', stop);
  try {
    return await supervisor.run();
  } finally {
    if (pidfile) removePid(pidfile);
    runtime.signals.off('SIGHUP', reload);
    runtime.signals.off('SIGTERM', stop);
    runtime.signals.off('SIGINT', stop);
  }
}
