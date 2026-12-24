import { EventEmitter } from 'node:events';
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import * as tls from 'node:tls';
import { getSystemErrorName } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gate, type GateModules, type HealthCheck } from './health.js';

type GetServer = NonNullable<GateModules['cluster']['_getServer']>;
type Server = Parameters<GetServer>[0];
type Query = Parameters<GetServer>[1];
type Handle = NonNullable<Parameters<Parameters<GetServer>[2]>[1]>;

const OWNER = Symbol('owner');
const servers: http.Server[] = [];

/** `gate()` in this process, with a cluster that notes what it gets. */
function setup(check: HealthCheck = { path: '/healthz' }, modules: Partial<GateModules> = {}) {
  const real = {
    listen: vi.fn<Handle['listen']>(() => 0),
    close: vi.fn<Handle['close']>(),
    unref: vi.fn<Handle['unref']>(),
  };
  const opened: { server: Server; query: Query }[] = [];
  const result: { error: number; wait?: Promise<void> } = { error: 0 };
  const cluster: GateModules['cluster'] = {
    _getServer: (server, query, callback) => {
      opened.push({ server, query });
      server._setServerData?.(server._getServerData?.());
      if (server instanceof EventEmitter && 'address' in server) server.address();
      const answer = (): void =>
        callback(result.error, result.error ? null : ({ ...real } as unknown as Handle));
      if (result.wait) void result.wait.then(answer);
      else answer();
    },
  };
  const report = vi.fn<(state: string) => void>();
  const builtin = { EventEmitter, http, https, net, tls, getSystemErrorName };
  gate(check, { ...builtin, cluster, report, ...modules });

  /** What `net.Server.listen()` does in a process of a cluster. */
  const listen = (server: EventEmitter, query: Partial<Query> = {}): Handle => {
    const complete = { address: '127.0.0.1', port: 3000, addressType: 4, ...query };
    let handle: Handle | null = null;
    cluster._getServer!(server as Server, complete, (_error, given) => (handle = given));
    const held = handle! as Handle;
    (server as Server)._handle = held;
    held.onconnection = 'accept';
    (held as Record<symbol, unknown>)[OWNER] = server;
    held.listen(511);
    return held;
  };
  return { cluster, listen, opened, real, report, result };
}

function app(status: number | (() => number)): http.Server {
  const server = http.createServer((_request, response) => {
    response.statusCode = typeof status === 'number' ? status : status();
    response.end();
  });
  servers.push(server);
  return server;
}

const wait = (time: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, time);
  });

describe('gate', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });
  afterEach(() => {
    for (const server of servers.splice(0)) (server as unknown as Server)._handle?.close();
  });

  it('does nothing outside a cluster', () => {
    const cluster: GateModules['cluster'] = {};
    const report = vi.fn<(state: string) => void>();
    const modules = { cluster, EventEmitter, http, https, net, tls, getSystemErrorName, report };
    gate({ path: '/' }, modules);
    expect(cluster._getServer).toBeUndefined();
  });

  it('opens every port after a good answer, and says it once', async () => {
    const { listen, opened, report } = setup();
    let status = 503;
    const server = app(() => status);
    const metrics = app(404);
    const held = listen(server);
    listen(metrics, { port: 9000 });
    (metrics as unknown as Server)._unref = true;
    const address = {};
    (held.getsockname as (out: object) => number)(address);
    expect(address).toEqual({ address: '127.0.0.1', family: 'IPv4', port: 3000 });
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('status 503'));
    expect(opened).toEqual([]);

    status = 204;
    await vi.waitFor(() => expect(opened).toHaveLength(2));
    const handle = (server as unknown as Server)._handle as unknown as Record<symbol, unknown> &
      Handle;
    expect(handle).not.toBe(held);
    expect(handle.onconnection).toBe('accept');
    expect(handle[OWNER]).toBe(server);
    expect(handle.listen).toHaveBeenCalledWith(511);
    expect(handle.unref).toHaveBeenCalledOnce();

    // The next servers go directly to the cluster.
    listen(app(500), { port: 9001 });
    expect(opened).toHaveLength(3);
  });

  it('checks only the port that it gets, and only HTTP', async () => {
    const { listen, opened, report } = setup({ path: '/healthz', port: 3000 });
    listen(app(200), { port: 9000 });
    const socket = net.createServer();
    const held = listen(socket, { port: -1, address: '/app.sock' });
    expect(held.getsockname).toBeUndefined();
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('no HTTP server on port 3000'));
    expect(opened).toEqual([]);
    listen(app(200), { address: null });
    await vi.waitFor(() => expect(opened).toHaveLength(3));
  });

  it('leaves UDP to the cluster', () => {
    const { listen, opened } = setup();
    listen(new EventEmitter());
    expect(opened).toHaveLength(1);
  });

  it('stops the check when the app closes its server, then starts it again', async () => {
    const { listen, opened, report } = setup();
    const server = app(200);
    listen(server).close();
    (server as unknown as Server)._handle = null;
    await wait(300);
    expect(opened).toEqual([]);
    expect(report).not.toHaveBeenCalled();
    listen(net.createServer(), { address: null }).unref();
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('no HTTP server'));
    listen(app(200));
    await vi.waitFor(() => expect(opened).toHaveLength(2));
  });

  it('ignores the answer of a server that closed during the check', async () => {
    const { listen, opened } = setup();
    const server = app(() => {
      (server as unknown as Server)._handle!.close();
      return 200;
    });
    listen(server);
    await wait(400);
    expect(opened).toEqual([]);
  });

  it('does not open a server that closes while its port opens', async () => {
    const { listen, opened, result, real } = setup();
    const { promise, resolve } = Promise.withResolvers<void>();
    result.wait = promise;
    const server = app(200);
    const held = listen(server);
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    held.close();
    (server as unknown as Server)._handle = null;
    resolve();
    await vi.waitFor(() => expect(real.close).toHaveBeenCalledOnce());
    expect(real.listen).not.toHaveBeenCalled();
  });

  it('leaves out the connection of another program', async () => {
    const connect = ((options: net.TcpNetConnectOpts, callback: () => void) => {
      net.connect(options).on('error', () => {});
      return net.connect(options, callback);
    }) as typeof net.connect;
    const { listen, opened } = setup(undefined, { net: { ...net, connect } });
    const server = app(200);
    const connected = vi.fn<() => void>();
    server.on('connection', connected);
    listen(server);
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    expect(connected).toHaveBeenCalledOnce();
  });

  it('gives the data of the server to the cluster', async () => {
    const { listen } = setup();
    const set = vi.fn<(data: unknown) => void>();
    const server = Object.assign(app(200), { _getServerData: () => 'key', _setServerData: set });
    const held = listen(server);
    held.unref();
    (held.ref as () => void)();
    await vi.waitFor(() => expect(set).toHaveBeenCalledWith('key'));
  });

  it('reports a server that cuts its answer', async () => {
    const { listen, report } = setup();
    const server = http.createServer((_request, response) => {
      response.writeHead(200, { 'content-length': 10 });
      response.write('half', () => response.destroy());
    });
    servers.push(server);
    listen(server);
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('aborted'));
  });

  it('reports a port that the cluster cannot open', async () => {
    const { listen, result } = setup();
    result.error = -98;
    const server = app(200);
    const error = new Promise<NodeJS.ErrnoException>((resolve) => {
      server.on('error', resolve);
    });
    listen(server, { address: null });
    await expect(error).resolves.toMatchObject({ code: getSystemErrorName(-98), port: 3000 });
  });

  it('reports a server that cuts the connection, or gives no answer', async () => {
    const { listen, report } = setup();
    let cut = true;
    const server = http.createServer((request) => {
      if (cut) request.socket.destroy();
      cut = false;
    });
    servers.push(server);
    listen(server);
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('socket hang up'));
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('no answer in 5 s'), {
      timeout: 7000,
    });
  });

  it('starts a TLS connection with an HTTPS server', async () => {
    const { listen, report } = setup();
    const server = https.createServer(() => {});
    servers.push(server);
    listen(server, { port: 0 });
    // Without a certificate, the connection fails: `health.integration.test.ts` has one.
    await vi.waitFor(() => expect(report).toHaveBeenCalledOnce());
  });
});
