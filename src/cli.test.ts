import { describe, expect, it, vi } from 'vitest';
import { HELP, main, type Runtime } from './cli.js';
import { ReloadError } from './errors.js';

function setup() {
  const stdout = vi.fn<(text: string) => void>();
  const stderr = vi.fn<(text: string) => void>();
  const start = vi.fn<Runtime['start']>(async (_config, runtime) => {
    runtime.log('hello');
    return 0;
  });
  const requestReload = vi.fn<Runtime['requestReload']>(async () => {});
  const activate = vi.fn<Runtime['activate']>(async (_options, log) => log('done'));
  return { cwd: '/app', stdout, stderr, start, requestReload, activate };
}

describe('main', () => {
  it.each([[[]], [['--help']], [['app.js', '-h']]])('shows the help for %j', async (argv) => {
    const runtime = setup();
    await expect(main(argv, runtime)).resolves.toBe(0);
    expect(runtime.stdout).toHaveBeenCalledWith(HELP);
  });

  it.each([['--version'], ['-v']])('shows the version for %s', async (flag) => {
    const runtime = setup();
    await expect(main([flag], runtime)).resolves.toBe(0);
    expect(runtime.stdout).toHaveBeenCalledWith(__PKG_VERSION__);
  });

  it('starts the app, and leaves the arguments after -- to it', async () => {
    const runtime = setup();
    await expect(main(['app.js', '--', '--help'], runtime)).resolves.toBe(0);
    expect(runtime.start.mock.calls[0]![0]).toMatchObject({
      entry: '/app/app.js',
      args: ['--help'],
    });
    expect(runtime.stderr).toHaveBeenCalledWith('[handover] hello');
  });

  it('returns the exit code of the app, for the process manager', async () => {
    const runtime = setup();
    runtime.start.mockResolvedValue(1);
    await expect(main(['app.js'], runtime)).resolves.toBe(1);
  });

  it('reloads the app', async () => {
    const runtime = setup();
    await expect(main(['reload', '--pidfile', 'app.pid'], runtime)).resolves.toBe(0);
    expect(runtime.requestReload).toHaveBeenCalledWith('/app/app.pid', 60_000);
    expect(runtime.stdout).toHaveBeenCalledWith('The new version is in service.');
  });

  it('activates a release', async () => {
    const runtime = setup();
    const argv = ['activate', 'releases/2', '--current', 'current', '--pidfile', 'app.pid'];
    await expect(main(argv, runtime)).resolves.toBe(0);
    expect(runtime.activate.mock.calls[0]![0]).toMatchObject({ release: '/app/releases/2' });
    expect(runtime.stderr).toHaveBeenCalledWith('[handover] done');
    expect(runtime.stdout).toHaveBeenCalledWith('In service: /app/releases/2');
  });

  it('returns 1 for a failed reload, with the hint', async () => {
    const runtime = setup();
    runtime.requestReload.mockRejectedValue(new ReloadError('It failed.', 'Read the logs.'));
    await expect(main(['reload', '--pidfile', 'app.pid'], runtime)).resolves.toBe(1);
    expect(runtime.stderr.mock.calls).toEqual([['handover: It failed.'], ['Read the logs.']]);
  });

  it('returns 1 for an unknown error', async () => {
    const runtime = setup();
    runtime.start.mockRejectedValue('broken');
    await expect(main(['app.js'], runtime)).resolves.toBe(1);
    expect(runtime.stderr.mock.calls).toEqual([['handover: broken']]);
  });

  it('returns 2 for a usage error', async () => {
    await expect(main(['reload'], setup())).resolves.toBe(2);
  });

  it('writes to the standard streams by default', async () => {
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    await main(['--version']);
    await main(['reload']);
    expect(stdout).toHaveBeenCalledWith(`${__PKG_VERSION__}\n`);
    expect(stderr).toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
