import { execFileSync } from 'node:child_process';
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { errorMessage, RefusedError, ReloadError, ReplacedError } from './errors.js';
import type { ReloadResult } from './supervisor.js';

const POLL_INTERVAL = 100;

export const statusFile = (pidfile: string): string => `${pidfile}.status`;

/** Write a file in one step: a reader never sees half of it. */
function writeAtomic(path: string, content: string): void {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, content);
  renameSync(temporary, path);
}

function read(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

export function writePid(pidfile: string): void {
  writeAtomic(pidfile, String(process.pid));
}

/** Remove the PID file, unless another process has replaced it. */
export function removePid(pidfile: string): void {
  if (read(pidfile) === String(process.pid)) rmSync(pidfile, { force: true });
}

export function writeStatus(pidfile: string, result: ReloadResult): void {
  writeAtomic(statusFile(pidfile), JSON.stringify(result));
}

/** What this package needs to know about the processes of the machine. */
export interface Processes {
  kill: (pid: number, signal: NodeJS.Signals | 0) => unknown;
  /** The time since the start of a process and its command, as `ps` prints them. */
  describe: (pid: number) => string;
}

export const processes: Processes = {
  kill: (pid, signal) => process.kill(pid, signal),
  describe: (pid) =>
    execFileSync('ps', ['-ww', '-o', 'etime=', '-o', 'args=', '-p', String(pid)], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }),
};

function isAlive(pid: number, { kill }: Processes): boolean {
  try {
    kill(pid, 0);
    return true;
  } catch (error) {
    // The process of another user.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** `[[days-]hours:]minutes:seconds`, in milliseconds. */
function elapsedTime(text: string): number {
  const [clock, days = '0'] = text.split('-').toReversed();
  const seconds = clock!.split(':').reduce((total, part) => total * 60 + Number(part), 0);
  return (Number(days) * 86_400 + seconds) * 1000;
}

/** `ps` counts in seconds. */
const CLOCK_MARGIN = 2000;

/**
 * The process that wrote its ID in this file, when it still runs. The system gives
 * the ID of a dead process to a new one: the writer started before it wrote the
 * file, a process that got its ID later started after.
 */
export function writerOf(
  path: string,
  { command, system = processes }: { command?: RegExp; system?: Processes } = {},
): number | undefined {
  const pid = Number(read(path));
  if (!Number.isInteger(pid) || pid <= 0 || !isAlive(pid, system)) return undefined;
  const now = Date.now();
  const writtenAt = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
  if (writtenAt === undefined) return undefined;
  let description: string;
  try {
    description = system.describe(pid).trim();
  } catch {
    // The process has just stopped, or this system has no complete `ps` and nobody can tell.
    return isAlive(pid, system) ? pid : undefined;
  }
  const [, elapsed, args] = /^(\S+)\s+(.*)$/s.exec(description) ?? [];
  if (elapsed === undefined || args === undefined) return undefined;
  if (now - elapsedTime(elapsed) > writtenAt + CLOCK_MARGIN) return undefined;
  return command && !command.test(args) ? undefined : pid;
}

/** The `handover` process of this PID file, when it runs. */
export const runningApp = (pidfile: string, system?: Processes): number | undefined =>
  writerOf(pidfile, { command: /handover/, system });

/** Ask a running `handover` to reload, and wait until the new version is in service. */
export async function requestReload(
  pidfile: string,
  timeout: number,
  system: Processes = processes,
): Promise<void> {
  const pid = runningApp(pidfile, system);
  if (pid === undefined) {
    throw new ReloadError(
      `No app runs with the PID file ${pidfile}.`,
      'Start the app with the same --pidfile, or read its logs.',
    );
  }

  rmSync(statusFile(pidfile), { force: true });
  try {
    system.kill(pid, 'SIGHUP');
  } catch (error) {
    throw new ReloadError(
      `Process ${pid} did not get the signal: ${errorMessage(error)}`,
      'Is the app running, with the same user?',
    );
  }

  const end = Date.now() + timeout;
  while (Date.now() < end) {
    // oxlint-disable-next-line no-await-in-loop -- poll the status file
    await delay(POLL_INTERVAL);
    const status = read(statusFile(pidfile));
    if (status) {
      const result = JSON.parse(status) as ReloadResult;
      if (result.ok) return;
      if (result.replaced) throw new ReplacedError(result.error);
      throw new RefusedError(result.error);
    }
    if (!isAlive(pid, system)) throw new ReloadError(`Process ${pid} stopped during the reload.`);
  }
  throw new ReloadError(`No result after ${timeout / 1000} s.`, 'Read the logs of the app.');
}

/** Wait until the app has started: it writes its PID file when all its processes listen. */
export async function waitForApp(pidfile: string, timeout: number): Promise<boolean> {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (read(pidfile) !== undefined && runningApp(pidfile) !== undefined) return true;
    // oxlint-disable-next-line no-await-in-loop -- poll the PID file
    await delay(POLL_INTERVAL);
  }
  return false;
}
