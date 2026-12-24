/** Runs the preloaded code in a real process: it changes `node:http`. */
import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { connect } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { preload } from './preload.js';

const APP = `
import { createServer } from 'node:http';
const server = createServer((request, response) => response.end('answer'));
server.on('connection', () => process.send('connection'));
process.on('message', () => {
  server.close();
  process.send('closed');
});
server.listen(0, '127.0.0.1', () => process.send(server.address().port));
`;

const REQUEST = 'GET / HTTP/1.1\r\nHost: localhost\r\n\r\n';

let app: ChildProcess;
afterEach(() => {
  app.kill('SIGKILL');
});

/** Open a connection, send `requests` requests on it, then close the server. */
async function setup(execArgv: string[], requests: number) {
  const args = [...execArgv, '--input-type=module', '--eval', APP];
  app = spawn(process.execPath, args, { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const [port] = (await once(app, 'message')) as [number];
  const accepted = once(app, 'message');
  const socket = connect(port, '127.0.0.1');
  // A destroyed connection can give an error before its end.
  socket.on('error', () => {});
  await accepted;
  for (let sent = 0; sent < requests; sent += 1) {
    socket.write(REQUEST);
    // oxlint-disable-next-line no-await-in-loop -- one request at a time
    await once(socket, 'data');
  }
  let text = '';
  socket.on('data', (chunk) => (text += String(chunk)));
  // Not `once()`: it rejects when an error comes before the end.
  const { promise: ended, resolve } = Promise.withResolvers<string>();
  socket.on('close', () => resolve(text));
  const closed = once(app, 'message');
  app.send('close');
  await closed;
  return { socket, ended };
}

describe('preload', () => {
  it.each([
    ['has just arrived', 0],
    ['has had an answer', 1],
  ])(
    'answers a request on a connection that %s when the server closes',
    async (_name, requests) => {
      const { socket, ended } = await setup(['--import', preload()], requests);
      socket.write(REQUEST);
      await expect(ended).resolves.toMatch(/^HTTP\/1\.1 200 OK[^]*answer$/);
    },
  );

  it('is necessary: Node.js alone destroys an idle connection at once', async () => {
    const { socket, ended } = await setup([], 1);
    socket.write(REQUEST);
    await expect(ended).resolves.toBe('');
  });

  it('still closes an idle connection, after one second', async () => {
    const { ended } = await setup(['--import', preload()], 1);
    const start = Date.now();
    await expect(ended).resolves.toBe('');
    expect(Date.now() - start).toBeGreaterThan(500);
  });
});
