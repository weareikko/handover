import { describe, expect, it } from 'vitest';
import { resolveConfig } from './config.js';
import { UsageError } from './errors.js';

describe('resolveConfig', () => {
  it('gives the defaults of start', () => {
    expect(resolveConfig(['dist/index.js'], '/app')).toEqual({
      command: 'start',
      entry: '/app/dist/index.js',
      args: [],
      cwd: '/app',
      pidfile: undefined,
      envFile: undefined,
      node: undefined,
      workers: 1,
      health: undefined,
      startTimeout: 20_000,
      drainTimeout: 10_000,
      stopTimeout: 10_000,
    });
  });

  it('resolves the entry and the environment file from --cwd, and the PID file from here', () => {
    const argv = ['start', 'index.js', '--cwd', 'current', '--pidfile', 'app.pid'];
    argv.push('--dotenv', '.env', '--workers', '2', '--drain-timeout', '0.5');
    argv.push('--node', '.node/bin/node', '--', '--port', '1');
    expect(resolveConfig(argv, '/app')).toMatchObject({
      entry: '/app/current/index.js',
      cwd: '/app/current',
      pidfile: '/app/app.pid',
      envFile: '/app/current/.env',
      node: '/app/current/.node/bin/node',
      workers: 2,
      drainTimeout: 500,
      args: ['--port', '1'],
    });
  });

  it('resolves reload', () => {
    expect(resolveConfig(['reload', '--pidfile', 'app.pid', '--timeout', '5'], '/app')).toEqual({
      command: 'reload',
      pidfile: '/app/app.pid',
      timeout: 5000,
    });
  });

  it('resolves activate', () => {
    const argv = ['activate', 'releases/2', '--current', 'current', '--pidfile', 'app.pid'];
    expect(resolveConfig(argv, '/app')).toEqual({
      command: 'activate',
      release: '/app/releases/2',
      current: '/app/current',
      pidfile: '/app/app.pid',
      restart: undefined,
      keep: undefined,
      timeout: 60_000,
    });
    argv.push('--restart', 'systemctl restart app', '--keep', '5', '--timeout', '90');
    expect(resolveConfig(argv, '/app')).toMatchObject({
      restart: 'systemctl restart app',
      keep: 5,
      timeout: 90_000,
    });
  });

  it.each([
    ['/healthz', { path: '/healthz' }],
    [':3000/health?full=1', { path: '/health?full=1', port: 3000 }],
  ])('reads --health %s', (value, expected) => {
    expect(resolveConfig(['a.js', '--health', value], '/app')).toMatchObject({ health: expected });
  });

  it('accepts the longest timer of Node.js', () => {
    const config = resolveConfig(['a.js', '--drain-timeout', '2147483.647'], '/app');
    expect(config).toMatchObject({ drainTimeout: 2_147_483_647 });
  });

  it.each([
    [['a.js', '--health', 'healthz']],
    [['a.js', '--health', 'http://127.0.0.1/healthz']],
    [['a.js', '--health', ':0/healthz']],
    [['a.js', '--health', ':70000/healthz']],
    [['activate']],
    [['activate', 'a', 'b', '--current', 'c', '--pidfile', 'p']],
    [['activate', 'a', '--pidfile', 'p']],
    [['activate', 'a', '--current', 'c']],
    [['activate', 'a', '--current', 'c', '--pidfile', 'p', '--keep', '0']],
    [['activate', 'a', '--current', 'c', '--pidfile', 'p', '--restart', ' ']],
    [['start']],
    [['a.js', 'b.js']],
    [['a.js', '--unknown']],
    [['a.js', '--workers', '0']],
    [['a.js', '--start-timeout', 'soon']],
    [['a.js', '--workers', '1.5']],
    [['a.js', '--start-timeout', '']],
    [['a.js', '--drain-timeout=-1']],
    [['a.js', '--stop-timeout', 'Infinity']],
    // Node.js ends a timer above 2147483647 ms at once.
    [['a.js', '--start-timeout', '2592000']],
    [['a.js', '--drain-timeout', '2147483.648']],
    [['a.js', '--stop-timeout', '2147483.648']],
    [['reload', '--pidfile', 'app.pid', '--timeout', '2147483.648']],
    [['activate', 'a', '--current', 'c', '--pidfile', 'p', '--timeout', '2147483.648']],
    [['reload', '--pidfile', 'app.pid', '--timeout', 'soon']],
    [['reload']],
  ])('refuses %j', (argv) => {
    expect(() => resolveConfig(argv, '/app')).toThrow(UsageError);
  });
});
