/** `handover activate` with real processes: each test checks which version answers. */
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Site } from './test-site.js';

let site: Site;
let options: string[];

beforeEach(async () => {
  site = await Site.create();
  options = ['--health', '/healthz', '--start-timeout', '2'];
});

afterEach(() => site.close());

/** What a process manager does: it stops the app, then starts it in the background. */
function restartCommand(): string {
  const start = site.command(...options).map((part) => `'${part}'`);
  const script = `echo restart >> restarts
if [ -f manager.pid ]; then kill "$(cat manager.pid)" 2>/dev/null; while kill -0 "$(cat manager.pid)" 2>/dev/null; do sleep 0.05; done; fi
'${process.execPath}' ${start.join(' ')} >> app.log 2>&1 &
echo $! > manager.pid`;
  writeFileSync(site.path('restart.sh'), script);
  return 'sh restart.sh';
}

const restarts = (): number =>
  existsSync(site.path('restarts'))
    ? readFileSync(site.path('restarts'), 'utf8').trim().split('\n').length
    : 0;

function activate(name: string, ...more: string[]) {
  const own = ['--current', 'current', '--pidfile', 'app.pid', '--restart', restartCommand()];
  return site.run('activate', `releases/${name}`, ...own, '--timeout', '6', ...more);
}

const active = (): string => realpathSync(site.path('current')).split('/').at(-1)!;

/** The app runs with v1, as after a first deployment. */
async function deployed(): Promise<void> {
  site.build('v1');
  await expect(activate('v1')).resolves.toMatchObject({ code: 0 });
  await expect(site.version()).resolves.toBe('v1');
}

describe('handover activate', () => {
  it('starts the first release, then reloads the next ones with no lost request', async () => {
    await deployed();
    expect(restarts()).toBe(1);
    const stop = site.load();
    /* oxlint-disable no-await-in-loop -- one deployment at a time */
    for (const name of ['v2', 'v3', 'v4']) {
      site.build(name);
      const { code, text } = await activate(name);
      expect(code).toBe(0);
      expect(text).toContain(`In service: ${site.path('releases', name)}`);
      await expect(site.version()).resolves.toBe(name);
    }
    /* oxlint-enable no-await-in-loop */
    const { versions, errors } = await stop();
    expect(errors).toEqual([]);
    expect(Object.keys(versions).toSorted()).toEqual(['v1', 'v2', 'v3', 'v4']);
    expect(restarts()).toBe(1);
    // Back to an older release: the same command.
    await expect(activate('v2')).resolves.toMatchObject({ code: 0 });
    await expect(site.version()).resolves.toBe('v2');
  });

  it('removes the link when the first release does not start', async () => {
    site.build('v1', { health: '500' });
    const { code, text } = await activate('v1');
    expect(code).toBe(1);
    expect(text).toContain('nothing is in service');
    expect(existsSync(site.path('current'))).toBe(false);
    expect(existsSync(site.path('releases', 'v1', 'app.mjs'))).toBe(true);
    site.build('v2');
    await expect(activate('v2')).resolves.toMatchObject({ code: 0 });
    await expect(site.version()).resolves.toBe('v2');
  });

  it('keeps the old version in service when the reload fails', async () => {
    await deployed();
    const target = readlinkSync(site.path('current'));
    const stop = site.load();
    site.build('v2', { health: '500' });
    const { code, text } = await activate('v2');
    expect(code).toBe(1);
    expect(text).toContain('status 500');
    expect(text).toContain(`still in service: ${site.path('releases', 'v1')}`);
    expect(readlinkSync(site.path('current'))).toBe(target);
    const { versions, errors } = await stop();
    expect(errors).toEqual([]);
    expect(Object.keys(versions)).toEqual(['v1']);
    expect(restarts()).toBe(1);
  });

  it('puts the previous release back when the new one starts, then fails in the same reload', async () => {
    await deployed();
    // The first process of this release listens after 500 ms, the next one stops.
    const listen = `import('node:fs').then(({ mkdirSync }) => {
      if (!mkdirSync('started', { recursive: true })) throw new Error('broken');
      setTimeout(() => server.listen(port, '127.0.0.1'), 500);
    })`;
    site.build('v2', { listen });
    const activation = activate('v2');
    await vi.waitUntil(() => existsSync(site.path('releases', 'v2', 'started')), {
      timeout: 10_000,
    });
    process.kill(site.pid(), 'SIGHUP');
    const { code, text } = await activation;
    expect(code).toBe(1);
    expect(text).toContain(`The previous release is in service: ${site.path('releases', 'v1')}`);
    expect(active()).toBe('v1');
    await expect(site.version()).resolves.toBe('v1');
  });

  it('writes a relative link back as it was', async () => {
    await deployed();
    rmSync(site.path('current'));
    symlinkSync('releases/v1', site.path('current'));
    site.build('v2', { source: "throw new Error('broken')" });
    await expect(activate('v2')).resolves.toMatchObject({ code: 1 });
    expect(readlinkSync(site.path('current'))).toBe('releases/v1');
  });

  it('starts an app that was stopped, or killed', async () => {
    await deployed();
    process.kill(site.pid(), 'SIGKILL');
    await vi.waitFor(() => expect(site.get()).rejects.toThrow('ECONNREFUSED'));
    expect(existsSync(site.path('app.pid'))).toBe(true);
    site.build('v2');
    await expect(activate('v2')).resolves.toMatchObject({ code: 0 });
    await expect(site.version()).resolves.toBe('v2');
    expect(restarts()).toBe(2);
  });

  it('starts the previous release again when the app was stopped and the new one is broken', async () => {
    await deployed();
    process.kill(site.pid(), 'SIGTERM');
    await vi.waitFor(() => expect(existsSync(site.path('app.pid'))).toBe(false));
    site.build('v2', { health: '500' });
    const { code, text } = await activate('v2');
    expect(code).toBe(1);
    expect(text).toContain('The previous release is in service');
    expect(active()).toBe('v1');
    await expect(site.version()).resolves.toBe('v1');
  });

  it('sends no signal to a process that got the ID of the app', async () => {
    await deployed();
    process.kill(site.pid(), 'SIGTERM');
    await vi.waitFor(() => expect(existsSync(site.path('app.pid'))).toBe(false));
    // Its command contains the name of the package, but it started after the file.
    const past = new Date(Date.now() - 60_000);
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', 'handover']);
    writeFileSync(site.path('app.pid'), String(other.pid));
    utimesSync(site.path('app.pid'), past, past);
    await expect(site.reload()).resolves.toMatchObject({ code: 1 });
    site.build('v2');
    await expect(activate('v2')).resolves.toMatchObject({ code: 0 });
    await expect(site.version()).resolves.toBe('v2');
    expect(other.signalCode).toBeNull();
    other.kill();
  });

  it('puts the previous release back when the reload gives no result in time', async () => {
    options = ['--health', '/healthz', '--start-timeout', '20'];
    await deployed();
    const stop = site.load();
    // Healthy after 4 s: after the end of --timeout.
    site.build('v2', { health: 'age() < 4000 ? 503 : 200' });
    const { code, text } = await activate('v2', '--timeout', '2.5');
    expect(code).toBe(1);
    expect(text).toContain('No result after 2.5 s');
    expect(active()).toBe('v1');
    const { errors } = await stop();
    expect(errors).toEqual([]);
    // The new version can go in service for a moment. The last word is for the link.
    await vi.waitFor(
      () => expect(readFileSync(site.path('app.pid.status'), 'utf8')).toContain('{"ok":true,'),
      { timeout: 10_000 },
    );
    await expect(site.version()).resolves.toBe('v1');
  });

  it('refuses a second activation at the same time, and forgets a killed one', async () => {
    await deployed();
    site.build('v2', { health: 'age() < 1500 ? 503 : 200' });
    site.build('v3');
    const first = activate('v2');
    await vi.waitFor(() => expect(active()).toBe('v2'), { interval: 20 });
    const second = await activate('v3');
    expect(second.code).toBe(1);
    expect(second.text).toContain('Another activation');
    await expect(first).resolves.toMatchObject({ code: 0 });
    await expect(site.version()).resolves.toBe('v2');

    site.build('v4', { health: 'age() < 1500 ? 503 : 200' });
    const own = ['--current', 'current', '--pidfile', 'app.pid'];
    const killed = spawn(
      process.execPath,
      [site.command()[0]!, 'activate', 'releases/v4', ...own],
      { cwd: site.directory },
    );
    await vi.waitFor(() => expect(active()).toBe('v4'), { interval: 20 });
    killed.kill('SIGKILL');
    await vi.waitFor(() => expect(killed.signalCode).toBe('SIGKILL'));
    expect(readdirSync(site.directory).filter((name) => name.includes('.lock.'))).toHaveLength(1);
    await expect(activate('v3')).resolves.toMatchObject({ code: 0 });
    await expect(site.version()).resolves.toBe('v3');
    expect(readdirSync(site.directory).filter((name) => name.includes('.lock.'))).toEqual([]);
  });

  it('deletes the oldest releases, and nothing else', async () => {
    await deployed();
    mkdirSync(site.path('releases', 'uploads'));
    writeFileSync(site.path('releases', 'notes.txt'), '');
    site.build('not-activated');
    symlinkSync(site.path('releases', 'v1'), site.path('releases', 'stable'));
    /* oxlint-disable no-await-in-loop -- one deployment at a time */
    for (const name of ['v2', 'v3', 'v4']) {
      site.build(name);
      await expect(activate(name, '--keep', '3')).resolves.toMatchObject({ code: 0 });
    }
    /* oxlint-enable no-await-in-loop */
    const others = ['not-activated', 'notes.txt', 'stable', 'uploads'];
    expect(readdirSync(site.path('releases'))).toEqual([...others, 'v2', 'v3', 'v4']);
    // With one release to keep, the previous one stays too.
    site.build('v5');
    await expect(activate('v5', '--keep', '1')).resolves.toMatchObject({ code: 0 });
    expect(readdirSync(site.path('releases'))).toEqual([...others, 'v4', 'v5']);
    await expect(site.version()).resolves.toBe('v5');
  });

  it('follows a release path that is a link, and replaces a link to a deleted release', async () => {
    await deployed();
    symlinkSync('v2', site.path('releases', 'latest'));
    site.build('v2');
    await expect(activate('latest')).resolves.toMatchObject({ code: 0 });
    expect(readlinkSync(site.path('current'))).toBe(realpathSync(site.path('releases', 'v2')));
    rmSync(site.path('releases', 'v2'), { recursive: true });
    site.build('v3', { health: '500' });
    const { code, text } = await activate('v3');
    expect(code).toBe(1);
    expect(text).toContain('The old process still runs');
    expect(existsSync(site.path('current'))).toBe(false);
    await expect(site.version()).resolves.toBe('v2');
    site.build('v4');
    await expect(activate('v4')).resolves.toMatchObject({ code: 0 });
    await expect(site.version()).resolves.toBe('v4');
  });

  it('changes nothing when it cannot work', async () => {
    await deployed();
    const own = ['--current', 'current', '--pidfile', 'app.pid'];
    for (const [path, message] of [
      ['.', 'this directory is not a release'],
      ['/', 'this directory is not a release'],
      ['releases/missing', 'does not exist'],
      ['restart.sh', 'is not a directory'],
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      const { code, text } = await site.run('activate', path!, ...own);
      expect(code).toBe(1);
      expect(text).toContain(message);
    }
    site.build('v2');
    const directory = await site.run(
      'activate',
      'releases/v2',
      '--current',
      'releases',
      '--pidfile',
      'app.pid',
    );
    expect(directory.text).toContain('is not a symbolic link');
    const stopped = await site.run(
      'activate',
      'releases/v2',
      '--current',
      'current',
      '--pidfile',
      'x.pid',
    );
    expect(stopped.text).toContain('Nothing has changed');
    expect(active()).toBe('v1');
    await expect(site.version()).resolves.toBe('v1');
  });
});
