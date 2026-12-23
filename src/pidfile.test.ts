import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { removePid, requestReload, statusFile, writePid, writeStatus } from './pidfile.js';
import { makeDirectory } from './test-utils.js';

let pidfile: string;
beforeEach(() => {
  pidfile = join(makeDirectory(), 'app.pid');
});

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

describe('requestReload', () => {
  it('ignores an old status and waits for the new one', async () => {
    writeFileSync(pidfile, '123');
    writeStatus(pidfile, { ok: false, error: 'old' });
    const calls: unknown[] = [];
    await requestReload(pidfile, 2000, (pid, signal) => {
      calls.push([pid, signal, existsSync(statusFile(pidfile))]);
      if (signal === 0) writeStatus(pidfile, { ok: true });
    });
    expect(calls).toEqual([
      [123, 'SIGHUP', false],
      [123, 0, false],
    ]);
  });

  it('fails when the new version does not start', async () => {
    writeFileSync(pidfile, '123');
    const reload = requestReload(pidfile, 2000, () => {
      writeStatus(pidfile, { ok: false, error: 'code 1' });
    });
    await expect(reload).rejects.toThrow('The new version did not start: code 1');
  });

  it('fails without a PID', async () => {
    await expect(requestReload(pidfile, 100)).rejects.toThrow('No process ID');
    writeFileSync(pidfile, '-1');
    await expect(requestReload(pidfile, 100)).rejects.toThrow('No process ID');
  });

  it('fails when the process does not run', async () => {
    // Above the highest process ID that Linux and macOS give.
    writeFileSync(pidfile, '99999999');
    await expect(requestReload(pidfile, 100)).rejects.toThrow('did not get the signal');
  });

  it('fails when the process stops during the reload', async () => {
    writeFileSync(pidfile, '123');
    const reload = requestReload(pidfile, 2000, (_pid, signal) => {
      if (signal === 0) throw new Error('ESRCH');
    });
    await expect(reload).rejects.toThrow('stopped during the reload');
  });

  it('fails after the timeout', async () => {
    writeFileSync(pidfile, '123');
    await expect(requestReload(pidfile, 150, () => true)).rejects.toThrow('No result after 0.15 s');
  });
});
