import { resolveConfig } from './config.js';
import { errorMessage, HandoverError } from './errors.js';
import { requestReload } from './pidfile.js';
import { defaultStartRuntime, start } from './start.js';

export const HELP = `Usage: handover [start] <file> [options] [-- <arguments of the app>]
       handover reload --pidfile <file> [--timeout <seconds>]

${__PKG_NAME__} ${__PKG_VERSION__}: run a Node.js server, and reload it with no lost request.

Commands:
  start                      Run the app (default). SIGHUP reloads it, SIGTERM stops it.
  reload                     Reload a running app and wait for the result. Exit code 1 when the
                             new version does not start: the previous one stays in service.

Options of start:
  --cwd <directory>          Working directory of the app. A symbolic link is followed again at
                             each reload (default: the current directory)
  --pidfile <file>           Where to write the process ID, for \`handover reload\`
  --dotenv <file>            Environment file, from --cwd, read again at each reload
  --node <path>              Node.js binary of the app, from --cwd, read again at each reload
                             (default: the one that runs handover)
  --workers <number>         Number of app processes (default: 1)
  --start-timeout <seconds>  Time for a new process to listen (default: 20)
  --drain-timeout <seconds>  Time for an old process to finish its requests (default: 10)
  --stop-timeout <seconds>   Time between SIGTERM and SIGKILL (default: 10)

Options of reload:
  --pidfile <file>           The PID file of the running app
  --timeout <seconds>        Time to wait for the result (default: 60)

  --help, -h                 Show this help
  --version, -v              Show the version

Documentation: https://github.com/weareikko/handover#readme`;

export interface Runtime {
  cwd: string;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  start: typeof start;
  requestReload: typeof requestReload;
}

function defaultRuntime(): Runtime {
  return {
    cwd: process.cwd(),
    stdout: (text) => process.stdout.write(`${text}\n`),
    stderr: (text) => process.stderr.write(`${text}\n`),
    start,
    requestReload,
  };
}

/** Run the `handover` command and return its exit code: 1 for a failure, 2 for a usage error. */
export async function main(
  argv: string[] = process.argv.slice(2),
  overrides: Partial<Runtime> = {},
): Promise<number> {
  const runtime = { ...defaultRuntime(), ...overrides };
  const separator = argv.indexOf('--');
  const own = separator === -1 ? argv : argv.slice(0, separator);
  if (own.length === 0 || own.includes('--help') || own.includes('-h')) {
    runtime.stdout(HELP);
    return 0;
  }
  if (own.includes('--version') || own.includes('-v')) {
    runtime.stdout(__PKG_VERSION__);
    return 0;
  }

  try {
    const config = resolveConfig(argv, runtime.cwd);
    if (config.command === 'start') {
      const log = (message: string): void => runtime.stderr(`[handover] ${message}`);
      return await runtime.start(config, defaultStartRuntime(log));
    }
    await runtime.requestReload(config.pidfile, config.timeout);
    runtime.stdout('The new version is in service.');
    return 0;
  } catch (error) {
    runtime.stderr(`handover: ${errorMessage(error)}`);
    if (error instanceof HandoverError && error.hint) runtime.stderr(error.hint);
    return error instanceof HandoverError && error.code === 'USAGE_ERROR' ? 2 : 1;
  }
}
