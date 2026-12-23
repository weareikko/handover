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

  it.each([
    [['start']],
    [['a.js', 'b.js']],
    [['a.js', '--unknown']],
    [['a.js', '--workers', '0']],
    [['a.js', '--start-timeout', 'soon']],
    [['a.js', '--start-timeout', '']],
    [['reload']],
  ])('refuses %j', (argv) => {
    expect(() => resolveConfig(argv, '/app')).toThrow(UsageError);
  });
});
