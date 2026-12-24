import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { ActivateOptions } from './activate.js';
import { errorMessage, UsageError } from './errors.js';
import { type HealthCheck, parseHealth } from './health.js';

export interface StartConfig {
  command: 'start';
  /** The file to run, absolute. */
  entry: string;
  /** Arguments for the app. */
  args: string[];
  cwd: string;
  pidfile?: string;
  envFile?: string;
  /** The Node.js binary of the app processes, absolute. */
  node?: string;
  workers: number;
  /** What a new process must answer before it goes in service. */
  health?: HealthCheck;
  /** Times in milliseconds. */
  startTimeout: number;
  drainTimeout: number;
  stopTimeout: number;
}

export interface ReloadConfig {
  command: 'reload';
  pidfile: string;
  /** In milliseconds. */
  timeout: number;
}

export interface ActivateConfig extends ActivateOptions {
  command: 'activate';
}

function parse<T>(parser: () => T): T {
  try {
    return parser();
  } catch (error) {
    throw new UsageError(errorMessage(error));
  }
}

/** The longest timer of Node.js, in milliseconds: a longer one ends at once. */
const LONGEST = 2 ** 31 - 1;

function seconds(name: string, value: string): number {
  const number = Number(value);
  if (value.trim() === '' || !Number.isFinite(number) || number < 0) {
    throw new UsageError(`--${name} is a number of seconds, not "${value}".`);
  }
  const time = number * 1000;
  if (time > LONGEST) {
    throw new UsageError(
      `--${name} is ${Math.floor(LONGEST / 1000)} seconds at most, not "${value}".`,
    );
  }
  return time;
}

function resolveReload(argv: string[], base: string): ReloadConfig {
  const { values } = parse(() =>
    parseArgs({
      args: argv,
      options: { pidfile: { type: 'string' }, timeout: { type: 'string', default: '60' } },
    }),
  );
  if (!values.pidfile) throw new UsageError('`handover reload` needs --pidfile.');
  return {
    command: 'reload',
    pidfile: resolve(base, values.pidfile),
    timeout: seconds('timeout', values.timeout),
  };
}

function resolveActivate(argv: string[], base: string): ActivateConfig {
  const { values, positionals } = parse(() =>
    parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        current: { type: 'string' },
        pidfile: { type: 'string' },
        restart: { type: 'string' },
        keep: { type: 'string' },
        timeout: { type: 'string', default: '60' },
      },
    }),
  );
  const [release, ...others] = positionals;
  if (!release || others.length > 0) {
    throw new UsageError('Give one directory: `handover activate <release>`.');
  }
  if (!values.current) throw new UsageError('`handover activate` needs --current.');
  if (!values.pidfile) throw new UsageError('`handover activate` needs --pidfile.');
  if (values.restart?.trim() === '') throw new UsageError('--restart is a command, not "".');
  const keep = values.keep === undefined ? undefined : Number(values.keep);
  if (keep !== undefined && (!Number.isInteger(keep) || keep < 1)) {
    throw new UsageError(`--keep is a number from 1, not "${values.keep}".`);
  }
  return {
    command: 'activate',
    release: resolve(base, release),
    current: resolve(base, values.current),
    pidfile: resolve(base, values.pidfile),
    restart: values.restart,
    keep,
    timeout: seconds('timeout', values.timeout),
  };
}

function resolveStart(argv: string[], base: string): StartConfig {
  const separator = argv.indexOf('--');
  const own = separator === -1 ? argv : argv.slice(0, separator);
  const args = separator === -1 ? [] : argv.slice(separator + 1);
  const { values, positionals } = parse(() =>
    parseArgs({
      args: own,
      allowPositionals: true,
      options: {
        cwd: { type: 'string', default: '.' },
        pidfile: { type: 'string' },
        // Not `env-file`: Node.js reads that option itself, even after the name of the script.
        dotenv: { type: 'string' },
        node: { type: 'string' },
        workers: { type: 'string', default: '1' },
        health: { type: 'string' },
        'start-timeout': { type: 'string', default: '20' },
        'drain-timeout': { type: 'string', default: '10' },
        'stop-timeout': { type: 'string', default: '10' },
      },
    }),
  );
  const [entry, ...others] = positionals;
  if (!entry) throw new UsageError('Give the file to run.');
  if (others.length > 0) {
    throw new UsageError(
      `One file to run, not ${positionals.length}.`,
      'Put the arguments of the app after `--`.',
    );
  }
  const workers = Number(values.workers);
  if (!Number.isInteger(workers) || workers < 1) {
    throw new UsageError(`--workers is a number from 1, not "${values.workers}".`);
  }
  // Never resolve symbolic links here: with `--cwd current`, each reload must follow the link again. `start.ts` does it.
  const cwd = resolve(base, values.cwd);
  return {
    command: 'start',
    entry: resolve(cwd, entry),
    args,
    cwd,
    pidfile: values.pidfile === undefined ? undefined : resolve(base, values.pidfile),
    envFile: values.dotenv === undefined ? undefined : resolve(cwd, values.dotenv),
    node: values.node === undefined ? undefined : resolve(cwd, values.node),
    workers,
    health: values.health === undefined ? undefined : parseHealth(values.health),
    startTimeout: seconds('start-timeout', values['start-timeout']),
    drainTimeout: seconds('drain-timeout', values['drain-timeout']),
    stopTimeout: seconds('stop-timeout', values['stop-timeout']),
  };
}

export function resolveConfig(
  argv: string[],
  base: string,
): StartConfig | ReloadConfig | ActivateConfig {
  const [command, ...rest] = argv;
  if (command === 'reload') return resolveReload(rest, base);
  if (command === 'activate') return resolveActivate(rest, base);
  return resolveStart(command === 'start' ? rest : argv, base);
}
