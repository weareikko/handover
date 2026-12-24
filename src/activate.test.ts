import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activate, type ActivateOptions } from './activate.js';
import { makeDirectory } from './test-utils.js';

/** Stands for `handover start`: the file `answer` of the release gives the result of a reload. */
const APP = `
import { readFileSync, writeFileSync } from 'node:fs';
writeFileSync('app.pid', String(process.pid));
process.on('SIGHUP', () => {
  const answer = readFileSync('current/answer', 'utf8');
  if (answer === 'exit') process.exit(1);
  if (answer) writeFileSync('app.pid.status', answer);
});
setInterval(() => {}, 1000);
`;
const OK = '{"ok":true}';
const REFUSED = '{"ok":false,"error":"broken"}';

let directory: string;
let apps: ChildProcess[] = [];
const log = vi.fn<(message: string) => void>();

beforeEach(() => {
  directory = makeDirectory();
  writeFileSync(join(directory, 'handover.mjs'), APP);
  log.mockClear();
});

afterEach(() => {
  for (const app of apps) app.kill('SIGKILL');
  apps = [];
  vi.restoreAllMocks();
});

async function start(): Promise<void> {
  apps.push(spawn(process.execPath, ['handover.mjs'], { cwd: directory, stdio: 'ignore' }));
  await vi.waitFor(() => expect(existsSync(join(directory, 'app.pid'))).toBe(true));
}

function build(name: string, answer = OK): string {
  const path = join(directory, 'releases', name);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'answer'), answer);
  return path;
}

const run = (name: string, more: Partial<ActivateOptions> = {}): Promise<void> =>
  activate(
    {
      release: join(directory, 'releases', name),
      current: join(directory, 'current'),
      pidfile: join(directory, 'app.pid'),
      timeout: 600,
      ...more,
    },
    log,
  );

/** The message and the hint of the error. */
const failure = (promise: Promise<void>): Promise<string> =>
  promise.then(
    () => 'no error',
    (error: Error & { hint?: string }) => `${error.message}\n${error.hint}`,
  );

const link = (): string => readlinkSync(join(directory, 'current'));

describe('activate', () => {
  it('changes the link, reloads and deletes the old releases', async () => {
    await start();
    // Not the file that marks a release.
    mkdirSync(join(directory, 'releases', '0', '.handover-release'), { recursive: true });
    for (const name of ['1', '2', '3']) {
      build(name);
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await run(name, { keep: 1 });
      expect(link()).toBe(join(directory, 'releases', name));
    }
    expect(readdirSync(join(directory, 'releases'))).toEqual(['0', '2', '3']);
    expect(log).toHaveBeenCalledWith('Old releases deleted: 1');
  });

  it('deletes a refused release before the ones that worked', async () => {
    await start();
    for (const [name, answer] of [['1'], ['2'], ['bad', REFUSED], ['3']] as const) {
      build(name, answer);
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await run(name, { keep: 3 }).catch(() => {});
    }
    expect(readdirSync(join(directory, 'releases'))).toEqual(['1', '2', '3']);
  });

  it('succeeds when it cannot delete the old releases', async () => {
    await start();
    build('1');
    // Without the permission to read it.
    chmodSync(join(directory, 'releases'), 0o300);
    await run('1', { keep: 1 });
    chmodSync(join(directory, 'releases'), 0o700);
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/^The old releases are not deleted: EACCES/),
    );
  });

  it('puts the link back after a refusal', async () => {
    await start();
    build('1');
    await run('1');
    build('2', REFUSED);
    const text = await failure(run('2'));
    expect(text).toContain('The new version did not start: broken');
    expect(text).toContain('still in service');
    // The same release again, for example for a new environment file.
    build('1', REFUSED);
    await expect(failure(run('1'))).resolves.toContain('still in service');
    expect(link()).toBe(join(directory, 'releases', '1'));
  });

  it('reloads the previous release when a version of the failed reload is in service', async () => {
    await start();
    build('1');
    await run('1');
    build('2', '{"ok":false,"error":"broken","replaced":true}');
    const text = await failure(run('2'));
    expect(text).toContain('The new version did not start: broken');
    expect(text).toContain(
      `The previous release is in service: ${join(directory, 'releases', '1')}`,
    );
    expect(link()).toBe(join(directory, 'releases', '1'));
  });

  it('reloads the previous release when the reload gives no result', async () => {
    await start();
    build('1');
    await run('1');
    build('2', '');
    await expect(failure(run('2'))).resolves.toContain('The previous release is in service');
    expect(link()).toBe(join(directory, 'releases', '1'));
    // The previous release gives no result either.
    build('1', '');
    await expect(failure(run('2'))).resolves.toContain('perhaps not in service');
  });

  it('says that nothing runs when the app stops during the reload', async () => {
    await start();
    build('1');
    await run('1');
    build('2', 'exit');
    await expect(failure(run('2'))).resolves.toContain('the app does not run: start it');
  });

  it('removes the link when there is no previous release', async () => {
    await start();
    build('1', REFUSED);
    await expect(failure(run('1'))).resolves.toContain('The old process still runs');
    expect(existsSync(join(directory, 'current'))).toBe(false);
    build('2', '');
    await expect(failure(run('2'))).resolves.toContain('perhaps with the new release');
    build('3', 'exit');
    await expect(failure(run('3'))).resolves.toContain('nothing is in service');
  });

  it('starts the app when it does not run', async () => {
    build('1');
    const restart = `cd '${directory}' && '${process.execPath}' handover.mjs & exit 3`;
    await run('1', { restart, timeout: 5000 });
    expect(log).toHaveBeenCalledWith('The command ended with code 3.');
    process.kill(Number(readFileSync(join(directory, 'app.pid'), 'utf8')), 'SIGKILL');
    // It cannot start again: the previous release neither.
    build('2');
    await expect(failure(run('2', { restart: 'true' }))).resolves.toContain('is not ready');
    const text = await failure(run('2', { restart: 'kill $$' }));
    expect(log).toHaveBeenCalledWith('The command ended with signal SIGTERM.');
    expect(text).toContain('the app is not ready after 0.6 s');
    expect(text).toContain('perhaps not in service');
    await expect(failure(run('2', { restart: 'no-such-command' }))).resolves.toContain(
      'the command cannot run',
    );
  });

  it('refuses what is not a release, without a change', async () => {
    build('1');
    const file = join(directory, 'handover.mjs');
    await expect(failure(run('missing'))).resolves.toContain('does not exist');
    await expect(failure(run('../handover.mjs'))).resolves.toContain('is not a directory');
    await expect(failure(run('..'))).resolves.toContain('is not a release');
    await expect(failure(run('1', { current: file }))).resolves.toContain('not a symbolic link');
    await expect(failure(run('1', { current: '/missing/link' }))).resolves.toContain(
      'No directory',
    );
    await expect(failure(run('1'))).resolves.toContain('Nothing has changed');
    expect(existsSync(join(directory, 'current'))).toBe(false);
  });

  it('changes nothing when the app belongs to another user', async () => {
    await start();
    build('1');
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
    });
    await expect(failure(run('1'))).resolves.toContain('cannot get a signal: kill EPERM');
    kill.mockRestore();
    expect(existsSync(join(directory, 'current'))).toBe(false);
  });

  it('replaces a link to a deleted release', async () => {
    await start();
    build('1');
    symlinkSync('releases/deleted', join(directory, 'current'));
    await run('1');
    expect(link()).toBe(join(directory, 'releases', '1'));
  });

  it('refuses a second activation at the same time', async () => {
    await start();
    build('1');
    const other = spawn('sleep', ['30']);
    await once(other, 'spawn');
    writeFileSync(join(directory, `current.lock.${other.pid}`), String(other.pid));
    writeFileSync(join(directory, 'current.lock.txt'), '');
    await expect(failure(run('1'))).resolves.toContain('Another activation');
    other.kill('SIGKILL');
    await once(other, 'exit');
    await run('1');
    expect(readdirSync(directory).filter((name) => name.includes('.lock.'))).toEqual([
      'current.lock.txt',
    ]);
  });
});
