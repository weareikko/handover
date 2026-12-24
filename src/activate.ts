import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  lstatSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { ActivateError, errorMessage, RefusedError } from './errors.js';
import { lock } from './lock.js';
import { requestReload, runningApp, waitForApp } from './pidfile.js';

export interface ActivateOptions {
  /** The directory of the new version, absolute. */
  release: string;
  /** The symbolic link to the version in service, absolute. */
  current: string;
  pidfile: string;
  /** The shell command that starts the app when it does not run. */
  restart?: string;
  /** Number of releases to keep. Without it, nothing is deleted. */
  keep?: number;
  /** Time to wait for each reload or start, in milliseconds. */
  timeout: number;
}

/**
 * A release is a directory that `activate` has marked with this file. Nothing
 * else is ever deleted, whatever its name.
 */
export const MARKER = '.handover-release';

interface Link {
  /** What the link contains, to write it again without a change. */
  target: string;
  /** The directory of the release. */
  path: string;
}

function readCurrent(current: string): Link | undefined {
  const stats = lstatSync(current, { throwIfNoEntry: false });
  if (!stats) return undefined;
  if (!stats.isSymbolicLink()) {
    throw new ActivateError(
      `${current} is not a symbolic link.`,
      'Move it, then activate again: the command never replaces a file or a directory.',
    );
  }
  try {
    return { target: readlinkSync(current), path: realpathSync(current) };
  } catch {
    // The release behind the link no longer exists: there is nothing to go back to.
    return undefined;
  }
}

/** Change the link in one step: at each moment, it points to a complete release. */
function pointTo(current: string, target: string): void {
  const temporary = `${current}.${process.pid}.tmp`;
  rmSync(temporary, { force: true });
  symlinkSync(target, temporary);
  renameSync(temporary, current);
}

function resolveRelease({ release, current, pidfile }: ActivateOptions): string {
  let path: string;
  try {
    path = realpathSync(release);
  } catch (error) {
    throw new ActivateError(`The release does not exist: ${errorMessage(error)}`);
  }
  if (!statSync(path).isDirectory()) throw new ActivateError(`${release} is not a directory.`);
  for (const file of [current, pidfile]) {
    let directory: string;
    try {
      directory = realpathSync(dirname(file));
    } catch (error) {
      throw new ActivateError(`No directory for ${file}: ${errorMessage(error)}`);
    }
    // Also refuses `/`, `.` and the directory of all the releases.
    if (!/^\.\.(\/|$)/.test(relative(path, directory))) {
      throw new ActivateError(
        `${file} is inside ${path}: this directory is not a release.`,
        'Keep the link and the PID file outside the releases.',
      );
    }
  }
  return path;
}

function modifiedAt(path: string): number | undefined {
  const stats = lstatSync(path, { throwIfNoEntry: false });
  return stats?.isFile() ? stats.mtimeMs : undefined;
}

/** Delete the old releases next to `release`, and return their names. */
export function prune(release: string, keep: number, protectedPaths: string[]): string[] {
  const parent = dirname(release);
  return readdirSync(parent, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => ({ name, activatedAt: modifiedAt(join(parent, name, MARKER)) }))
    .filter(
      (entry): entry is { name: string; activatedAt: number } => entry.activatedAt !== undefined,
    )
    .toSorted((a, b) => b.activatedAt - a.activatedAt)
    .slice(keep)
    .map(({ name }) => name)
    .filter((name) => {
      const path = join(parent, name);
      if (protectedPaths.includes(path)) return false;
      rmSync(path, { recursive: true, force: true });
      return true;
    });
}

/** Run the command of the user, which prints on the standard error. */
async function runRestart(
  command: string,
  timeout: number,
  log: (message: string) => void,
): Promise<void> {
  log(`Run: ${command}`);
  const child = spawn(command, { shell: true, stdio: ['ignore', 2, 2], timeout });
  const [code, signal] = (await once(child, 'exit')) as [number | null, string | null];
  if (code === 126 || code === 127) throw new Error(`the command cannot run: ${command}`);
  // Not an error yet: Supervisor also fails for an app that was not running, then starts it.
  if (code !== 0) log(`The command ended with ${signal ? `signal ${signal}` : `code ${code}`}.`);
}

/** Start the app with the release behind the link, and wait until it is ready. */
async function restartApp(
  { pidfile, restart, timeout }: ActivateOptions & { restart: string },
  log: (message: string) => void,
): Promise<void> {
  // A PID file that stays here belongs to a process that has stopped.
  rmSync(pidfile, { force: true });
  await runRestart(restart, timeout, log);
  if (!(await waitForApp(pidfile, timeout))) {
    throw new Error(`the app is not ready after ${timeout / 1000} s`);
  }
}

/** Put the previous release back after a failure, and say what is in service. */
async function goBack(
  options: ActivateOptions,
  previous: Link | undefined,
  refused: boolean,
  log: (message: string) => void,
): Promise<string> {
  const { current, pidfile, restart, timeout } = options;
  if (!previous) {
    rmSync(current, { force: true });
    if (refused)
      return 'There is no previous release: the link is removed. The old process still runs.';
    return runningApp(pidfile) === undefined
      ? 'There is no previous release: the link is removed, and nothing is in service.'
      : 'There is no previous release: the link is removed. An app runs, perhaps with the new release.';
  }

  pointTo(current, previous.target);
  try {
    // Without a clear refusal, the new release can still go in service. A reload comes after what
    // runs now, and the last code wins.
    if (refused) return `The previous release is still in service: ${previous.path}`;
    if (runningApp(pidfile) !== undefined) await requestReload(pidfile, timeout);
    else if (restart !== undefined) await restartApp({ ...options, restart }, log);
    else return `The link points to ${previous.path} again, but the app does not run: start it.`;
    return `The previous release is in service: ${previous.path}`;
  } catch (error) {
    return `The link points to ${previous.path} again, but this release is perhaps not in service: ${errorMessage(error)}`;
  }
}

/** The reload needs a signal: find now that it is not permitted, before anything changes. */
function checkSignal(pid: number): void {
  try {
    process.kill(pid, 0);
  } catch (error) {
    throw new ActivateError(
      `Process ${pid} cannot get a signal: ${errorMessage(error)}. Nothing has changed.`,
      'Run the command with the user of the app.',
    );
  }
}

/**
 * Put a release in service: change the link, then reload the app, or start it when
 * it does not run. After a failure, the previous release is back in service.
 */
export async function activate(
  options: ActivateOptions,
  log: (message: string) => void,
): Promise<void> {
  const { current, pidfile, restart, keep, timeout } = options;
  const release = resolveRelease(options);
  const unlock = await lock(`${current}.lock`);
  if (!unlock) throw new ActivateError(`Another activation of ${current} runs.`);
  try {
    const previous = readCurrent(current);
    const pid = runningApp(pidfile);
    if (pid === undefined && restart === undefined) {
      throw new ActivateError(
        `No app runs with the PID file ${pidfile}. Nothing has changed.`,
        'Give the command that starts it with --restart.',
      );
    }
    if (pid !== undefined) checkSignal(pid);

    const marker = join(release, MARKER);
    writeFileSync(marker, `${new Date().toISOString()}\n`);
    pointTo(current, release);
    try {
      if (pid !== undefined) await requestReload(pidfile, timeout);
      else await restartApp({ ...options, restart: restart! }, log);
    } catch (error) {
      // The first to be deleted later: a release that worked is more useful.
      if (release !== previous?.path) utimesSync(marker, 0, 0);
      const result = await goBack(options, previous, error instanceof RefusedError, log);
      throw new ActivateError(
        `The release is not in service: ${release}\n${errorMessage(error)}`,
        `${result}\nThe directory of the new release is kept: read the logs of the app to find the cause.`,
      );
    }

    if (keep === undefined) return;
    try {
      const deleted = prune(release, keep, [release, ...(previous ? [previous.path] : [])]);
      if (deleted.length > 0) log(`Old releases deleted: ${deleted.join(', ')}`);
    } catch (error) {
      log(`The old releases are not deleted: ${errorMessage(error)}`);
    }
  } finally {
    unlock();
  }
}
