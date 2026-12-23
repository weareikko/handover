import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { errorMessage, ReloadError } from './errors.js';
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

export type Kill = (pid: number, signal: NodeJS.Signals | 0) => unknown;

function isRunning(pid: number, kill: Kill): boolean {
  try {
    kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Ask a running `handover` to reload, and wait until the new version is in service. */
export async function requestReload(
  pidfile: string,
  timeout: number,
  kill: Kill = (pid, signal) => process.kill(pid, signal),
): Promise<void> {
  const pid = Number(read(pidfile));
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new ReloadError(`No process ID in ${pidfile}.`, 'Start the app with the same --pidfile.');
  }

  rmSync(statusFile(pidfile), { force: true });
  try {
    kill(pid, 'SIGHUP');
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
      throw new ReloadError(
        `The new version did not start: ${result.error}`,
        'The previous version stays in service. Read the logs of the app.',
      );
    }
    if (!isRunning(pid, kill)) throw new ReloadError(`Process ${pid} stopped during the reload.`);
  }
  throw new ReloadError(`No result after ${timeout / 1000} s.`, 'Read the logs of the app.');
}
