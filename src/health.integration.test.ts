/** The health check with real processes: the new version must answer itself, not the old one. */
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freePort, Site } from './test-site.js';

let site: Site;

beforeEach(async () => {
  site = await Site.create();
  site.build('v1');
  site.link('v1');
});

afterEach(() => site.close());

async function start(...options: string[]): Promise<void> {
  site.start(...options);
  await site.ready();
}

function deploy(...release: Parameters<Site['build']>) {
  site.build(...release);
  site.link(release[0]);
  return site.reload();
}

const delay = (time: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, time);
  });

describe('--health', () => {
  it('refuses a version that answers 500, while the old one answers 200', async () => {
    await start('--health', '/healthz', '--start-timeout', '2');
    const stop = site.load();
    const { code, text } = await deploy('v2', { health: '500' });
    expect(code).toBe(1);
    expect(text).toContain('no good answer on /healthz after 2 s (status 500)');
    const { versions, errors } = await stop();
    expect(errors).toEqual([]);
    // No client got an answer of the broken version, even for a moment.
    expect(Object.keys(versions)).toEqual(['v1']);
    expect(versions.v1).toBeGreaterThan(100);
  });

  it('gives no client to a new version before it is healthy', async () => {
    await start('--health', '/healthz');
    const stop = site.load();
    const { code } = await deploy('v2', { health: 'age() < 1500 ? 503 : 200' });
    expect(code).toBe(0);
    await delay(200);
    const { versions, errors } = await stop();
    expect(errors).toEqual([]);
    // A version answers "too early" when a client comes before the first good check.
    expect(Object.keys(versions).toSorted()).toEqual(['v1', 'v2']);
  });

  it('waits for a port that opens late, after another port', async () => {
    const metrics = await freePort();
    const listen = `
      createServer((request, response) => response.end('metrics')).listen(${metrics}, '127.0.0.1');
      setTimeout(() => server.listen(port, '127.0.0.1'), 1500)`;
    site.build('v1', { listen });
    await start('--health', `:${site.port}/healthz`, '--start-timeout', '4');
    const stop = site.load();
    await expect(deploy('v2', { listen })).resolves.toMatchObject({ code: 0 });
    await expect(site.get({ port: metrics })).resolves.toBe('metrics');
    // This version opens only its metrics port, which answers 200 to every request.
    const broken = await deploy('v3', { listen: listen.replace(/setTimeout.*/, '') });
    expect(broken.code).toBe(1);
    expect(broken.text).toContain(`no HTTP server on port ${site.port}`);
    const { versions, errors } = await stop();
    expect(errors).toEqual([]);
    expect(Object.keys(versions).toSorted()).toEqual(['v1', 'v2']);
    await expect(site.get({ port: metrics })).resolves.toBe('metrics');
  });

  it('refuses a version that never listens or never answers', async () => {
    await start('--health', '/healthz', '--start-timeout', '1');
    const silent = await deploy('v2', { listen: 'setInterval(() => {}, 1000)' });
    expect(silent.text).toContain('(no server listens)');
    const slow = await deploy('v3', { health: '(() => { while (true); })()' });
    expect(slow.code).toBe(1);
    await expect(site.version()).resolves.toBe('v1');
  });

  it.each([
    ['another address', "server.listen(port, '127.0.0.2')", { host: '127.0.0.2' }],
    ['IPv6', "server.listen(port, '::1')", { host: '::1' }],
    ['every address', 'server.listen(port)', {}],
    ['a Unix socket', "server.listen(process.cwd() + '/../../app.sock')", { socket: true }],
  ])(
    'checks an app that listens on %s',
    async (_name, listen, { socket, ...options }: { socket?: boolean; host?: string }) => {
      const target = socket ? { socketPath: site.path('app.sock') } : options;
      site.build('v1', { listen });
      await start('--health', '/healthz', '--start-timeout', '2');
      await expect(site.get(target)).resolves.toMatch(/^v1 /);
      const stop = site.load(target);
      await expect(deploy('v2', { listen })).resolves.toMatchObject({ code: 0 });
      await expect(deploy('v3', { listen, health: '500' })).resolves.toMatchObject({ code: 1 });
      const { versions, errors } = await stop();
      expect(errors).toEqual([]);
      expect(Object.keys(versions).toSorted()).toEqual(['v1', 'v2']);
    },
  );

  it('checks an HTTPS server', async () => {
    const [key, certificate] = ['key.pem', 'cert.pem'].map((name) => site.path(name));
    const args = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=localhost'];
    execFileSync('openssl', [...args, '-keyout', key!, '-out', certificate!], { stdio: 'ignore' });
    const listen = `
      const [https, { readFileSync }] = [await import('node:https'), await import('node:fs')];
      const [key, cert] = [readFileSync('${key}'), readFileSync('${certificate}')];
      https.createServer({ key, cert }, app).listen(port, '127.0.0.1')`;
    site.build('v1', { listen });
    await start('--health', '/healthz', '--start-timeout', '2');
    const broken = await deploy('v2', { listen, health: '500' });
    expect(broken.text).toContain('status 500');
    await expect(deploy('v3', { listen })).resolves.toMatchObject({ code: 0 });
  });

  it('checks each process, and the one that replaces a crash', async () => {
    await start('--health', '/healthz', '--workers', '2');
    const stop = site.load();
    await expect(deploy('v2')).resolves.toMatchObject({ code: 0 });
    const { errors } = await stop();
    expect(errors).toEqual([]);
    process.kill(Number((await site.get()).split(' ')[1]), 'SIGKILL');
    await delay(3000);
    const processes = new Set<string>();
    /* oxlint-disable no-await-in-loop -- one request after the other */
    for (let count = 0; count < 10; count += 1) processes.add(await site.get());
    /* oxlint-enable no-await-in-loop */
    expect(processes.size).toBe(2);
    expect([...processes].join()).not.toContain('too early');
  });

  it('loses no request during reloads', async () => {
    await start('--health', '/healthz');
    const stop = site.load();
    for (let round = 0; round < 10; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one reload at a time
      await expect(site.reload()).resolves.toMatchObject({ code: 0 });
    }
    const { versions, errors } = await stop();
    expect(errors).toEqual([]);
    expect(versions.v1).toBeGreaterThan(500);
  });

  it('does not start an app that is not healthy, or whose port is taken', async () => {
    site.build('v1', { health: '404' });
    const app = site.start('--health', '/healthz', '--start-timeout', '1');
    await expect(once(app, 'exit')).resolves.toEqual([1, null]);
    expect(site.logs).toContain('no good answer on /healthz after 1 s (status 404)');

    site.build('v1');
    await start('--health', '/healthz');
    const second = site.start('--health', '/healthz', '--pidfile', 'second.pid');
    await expect(once(second, 'exit')).resolves.toEqual([1, null]);
    expect(site.logs).toContain('EADDRINUSE');
  });
});

describe('a second start with the same PID file', () => {
  it('takes the place of the first one as soon as it stops', async () => {
    // A process manager that changes the command of the service.
    const first = site.start();
    await site.ready();
    site.build('v2');
    site.link('v2');
    const second = site.start('--health', '/healthz');
    await vi.waitFor(() => expect(site.logs).toContain('wait until it stops'));
    // Without `--health`, the first one does not know that it is healthy.
    await expect(site.version()).resolves.toMatch(/^v1/);
    first.kill('SIGTERM');
    const stoppedAt = Date.now();
    await vi.waitFor(() => expect(site.version()).resolves.toBe('v2'), {
      interval: 20,
      timeout: 5000,
    });
    expect(Date.now() - stoppedAt).toBeLessThan(2000);
    await vi.waitFor(() => expect(site.pid()).toBe(second.pid));
    await expect(site.reload()).resolves.toMatchObject({ code: 0 });
  });
});

describe('stop', () => {
  it('lets an app leave by itself when it closes its server', async () => {
    // It does not call `process.exit()`: it leaves when it has nothing left to do.
    const listen = `
      process.removeAllListeners('SIGTERM');
      process.on('SIGTERM', () => server.close());
      server.listen(port, '127.0.0.1')`;
    site.build('v1', { listen });
    const app = site.start();
    await site.ready();
    const start_ = Date.now();
    app.kill('SIGTERM');
    await expect(once(app, 'exit')).resolves.toEqual([0, null]);
    expect(Date.now() - start_).toBeLessThan(3000);
  });
});
