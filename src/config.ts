import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { errorMessage, UsageError } from './errors.js';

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

function parse<T>(parser: () => T): T {
  try {
    return parser();
  } catch (error) {
    throw new UsageError(errorMessage(error));
  }
}

function seconds(name: string, value: string): number {
  const number = Number(value);
  if (value.trim() === '' || !Number.isFinite(number) || number < 0) {
    throw new UsageError(`--${name} is a number of seconds, not "${value}".`);
  }
  return number * 1000;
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
  // Never resolve symbolic links here: with `--cwd current`, each reload must follow the link again.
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
    startTimeout: seconds('start-timeout', values['start-timeout']),
    drainTimeout: seconds('drain-timeout', values['drain-timeout']),
    stopTimeout: seconds('stop-timeout', values['stop-timeout']),
  };
}

export function resolveConfig(argv: string[], base: string): StartConfig | ReloadConfig {
  const [command, ...rest] = argv;
  if (command === 'reload') return resolveReload(rest, base);
  return resolveStart(command === 'start' ? rest : argv, base);
}
