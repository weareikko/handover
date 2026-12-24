import { existsSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RefusedError, ReloadError } from './errors.js';
import {
  now,
  type Processes,
  processes,
  removePid,
  requestReload,
  runningApp,
  statusFile,
  waitForApp,
  writePid,
  writerOf,
  writeStatus,
} from './pidfile.js';
import { makeDirectory } from './test-utils.js';

let pidfile: string;
beforeEach(() => {
  pidfile = join(makeDirectory(), 'app.pid');
});

/** A machine where `handover` runs since an hour. */
const system = (kill: Processes['kill'] = () => true, line = '01:00:00 node handover.js') => ({
  kill,
  describe: () => `   ${line}\n`,
});

const failure = (code: string) => () => {
  throw Object.assign(new Error(`kill ${code}`), { code });
};

describe('PID file', () => {
  it('is written, then removed by its own process only', () => {
    writePid(pidfile);
    expect(readFileSync(pidfile, 'utf8')).toBe(String(process.pid));
    removePid(pidfile);
    expect(existsSync(pidfile)).toBe(false);
    writeFileSync(pidfile, '1');
    removePid(pidfile);
    expect(existsSync(pidfile)).toBe(true);
  });
});

describe('writerOf', () => {
  it('finds a real process, but not one that started after the file', () => {
    writeFileSync(pidfile, String(process.pid));
    expect(writerOf(pidfile)).toBe(process.pid);
    expect(writerOf(pidfile, { command: /a command that nobody has/ })).toBeUndefined();
    utimesSync(pidfile, 0, 0);
    expect(writerOf(pidfile)).toBeUndefined();
  });

  it.each([
    ['00:05 node handover.js', 60, undefined],
    ['00:59 node handover.js', 60, 123],
    ['59:00 node handover.js', 3600, undefined],
    ['1-00:00:10 node handover.js', 86_400, 123],
    ['23:59:00 node handover.js', 86_400, undefined],
    ['01:00:00 nginx', 60, undefined],
    ['', 60, undefined],
  ])('reads "%s" for a file that is %i s old', (line, age, expected) => {
    writeFileSync(pidfile, '123');
    const time = Date.now() / 1000 - age;
    utimesSync(pidfile, time, time);
    expect(runningApp(pidfile, system(undefined, line))).toBe(expected);
  });

  it('believes the file when nothing can describe the process', () => {
    writeFileSync(pidfile, '123');
    const describe_ = failure('ENOENT');
    expect(writerOf(pidfile, { system: { kill: () => true, describe: describe_ } })).toBe(123);
    const kill = vi.fn<Processes['kill']>().mockImplementationOnce(() => true);
    kill.mockImplementation(failure('ESRCH'));
    expect(writerOf(pidfile, { system: { kill, describe: describe_ } })).toBeUndefined();
  });

  it('sees the process of another user', () => {
    writeFileSync(pidfile, '123');
    expect(runningApp(pidfile, system(failure('EPERM')))).toBe(123);
    expect(runningApp(pidfile, system(failure('ESRCH')))).toBeUndefined();
  });

  it('ignores a file that disappears', () => {
    writeFileSync(pidfile, '123');
    expect(
      runningApp(
        pidfile,
        system(() => rmSync(pidfile)),
      ),
    ).toBeUndefined();
  });
});

describe('requestReload', () => {
  it('ignores an old status and waits for the new one', async () => {
    writeFileSync(pidfile, '123');
    writeStatus(pidfile, { ok: false, error: 'old' }, now());
    const calls: unknown[] = [];
    const kill: Processes['kill'] = (pid, signal) => {
      calls.push([pid, signal, existsSync(statusFile(pidfile))]);
      if (calls.length === 3) writeStatus(pidfile, { ok: true }, now());
    };
    await requestReload(pidfile, 2000, system(kill));
    expect(calls).toEqual([
      [123, 0, true],
      [123, 'SIGHUP', false],
      [123, 0, false],
    ]);
  });

  it('fails when the new version does not start', async () => {
    writeFileSync(pidfile, '123');
    const kill: Processes['kill'] = (_pid, signal) => {
      if (signal === 'SIGHUP') writeStatus(pidfile, { ok: false, error: 'code 1' }, now());
    };
    await expect(requestReload(pidfile, 2000, system(kill))).rejects.toThrow(
      'The new version did not start: code 1',
    );
  });

  it('ignores the result of an earlier request that comes just before the signal', async () => {
    writeFileSync(pidfile, '123');
    const earlier = now();
    let polls = 0;
    const kill: Processes['kill'] = (_pid, signal) => {
      if (signal === 'SIGHUP') writeStatus(pidfile, { ok: true }, earlier);
      else polls += 1;
      if (polls === 3) writeStatus(pidfile, { ok: false, error: 'code 1' }, now());
    };
    await expect(requestReload(pidfile, 2000, system(kill))).rejects.toThrow('code 1');
  });

  it('accepts the result of an older version of handover', async () => {
    writeFileSync(pidfile, '123');
    const kill: Processes['kill'] = (_pid, signal) => {
      if (signal === 'SIGHUP') writeFileSync(statusFile(pidfile), '{"ok":true}');
    };
    await expect(requestReload(pidfile, 2000, system(kill))).resolves.toBeUndefined();
  });

  it('says that the previous version is not alone in service any more', async () => {
    writeFileSync(pidfile, '123');
    const kill: Processes['kill'] = (_pid, signal) => {
      if (signal !== 'SIGHUP') return;
      writeStatus(pidfile, { ok: false, error: 'code 1', replaced: true }, now());
    };
    const error = await requestReload(pidfile, 2000, system(kill)).catch((reason) => reason);
    expect(error).toBeInstanceOf(ReloadError);
    // `activate` would then keep the version in service.
    expect(error).not.toBeInstanceOf(RefusedError);
    expect(error).toMatchObject({
      message: 'The new version did not start: code 1',
      hint: expect.stringContaining('started during this reload is in service'),
    });
  });

  it('fails when no app runs', async () => {
    await expect(requestReload(pidfile, 100)).rejects.toThrow('No app runs');
    writeFileSync(pidfile, '-1');
    await expect(requestReload(pidfile, 100)).rejects.toThrow('No app runs');
    // Above the highest process ID that Linux and macOS give.
    writeFileSync(pidfile, '99999999');
    await expect(requestReload(pidfile, 100, processes)).rejects.toThrow('No app runs');
  });

  it.each(['', '0', 'app', '1.5'])('sends no signal for the PID "%s"', async (content) => {
    writeFileSync(pidfile, content);
    const signals: unknown[] = [];
    // A signal to the PID 0 would reach the whole process group of the caller.
    const reload = requestReload(
      pidfile,
      100,
      system((pid) => signals.push(pid)),
    );
    await expect(reload).rejects.toThrow('No app runs');
    expect(signals).toEqual([]);
  });

  it('fails when the signal is not permitted', async () => {
    writeFileSync(pidfile, '123');
    const reload = requestReload(pidfile, 100, system(failure('EPERM')));
    await expect(reload).rejects.toThrow('did not get the signal: kill EPERM');
  });

  it('fails when the process stops during the reload', async () => {
    writeFileSync(pidfile, '123');
    const kill = vi.fn<Processes['kill']>().mockImplementation(failure('ESRCH'));
    kill.mockImplementationOnce(() => true).mockImplementationOnce(() => true);
    await expect(requestReload(pidfile, 2000, system(kill))).rejects.toThrow(
      'stopped during the reload',
    );
  });

  it('fails after the timeout', async () => {
    writeFileSync(pidfile, '123');
    await expect(requestReload(pidfile, 150, system())).rejects.toThrow('No result after 0.15 s');
  });
});

describe('waitForApp', () => {
  it('waits for a PID file, until the timeout', async () => {
    await expect(waitForApp(pidfile, 150)).resolves.toBe(false);
  });
});
