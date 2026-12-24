import type { EventEmitter } from 'node:events';
import type { Socket } from 'node:net';
import { UsageError } from './errors.js';

/** What a new process must answer before it goes in service. */
export interface HealthCheck {
  /** The path of the request, for example `/healthz`. */
  path: string;
  /** The port of the server to ask, for an app that opens several. */
  port?: number;
}

export function parseHealth(value: string): HealthCheck {
  const match = /^(?::(\d+))?(\/[^\s#]*)$/.exec(value);
  const port = match?.[1] === undefined ? undefined : Number(match[1]);
  if (!match || port === 0 || (port !== undefined && port > 65_535)) {
    throw new UsageError(
      `--health is a path such as /healthz, or a port and a path such as :3000/healthz, not "${value}".`,
    );
  }
  return { path: match[2]!, port };
}

type Handle = Record<PropertyKey, unknown> & {
  listen: (backlog: number) => number;
  close: () => void;
  unref: () => void;
  onconnection?: unknown;
};
type Query = { address: string | null; port: number | null; addressType: number | string | null };
type Callback = (error: number, handle: Handle | null) => void;
type GetServer = (server: ListeningServer, query: Query, callback: Callback) => void;
/** The private parts of `net.Server` that `node:cluster` uses. */
type ListeningServer = EventEmitter & {
  address: () => unknown;
  _handle: Handle | null;
  _unref?: boolean;
  _getServerData?: () => unknown;
  _setServerData?: (data: unknown) => void;
};

export interface GateModules {
  /** In a process of a cluster, `net.Server.listen()` calls `_getServer()` to ask for the port. */
  cluster: { _getServer?: GetServer };
  EventEmitter: typeof EventEmitter;
  http: typeof import('node:http');
  https: typeof import('node:https');
  net: typeof import('node:net');
  tls: typeof import('node:tls');
  getSystemErrorName: (error: number) => string;
  /** Tell the supervisor why the process is not in service yet. */
  report: (state: string) => void;
}

/**
 * Runs in each app process, before the app: keep its servers out of the cluster
 * until one answers the health check.
 *
 * The app believes that its server listens, but the primary process has not heard
 * of it: no client can reach it. The check goes to the server object itself, over a
 * private connection, and never over the shared port, where the previous version
 * could answer. The real `listen` comes after the first good answer.
 *
 * `preload.ts` puts the source of this function in a `data:` URL: it must use
 * nothing from outside.
 */
export function gate(check: HealthCheck, modules: GateModules): void {
  const { cluster, EventEmitter, http, https, net, tls, getSystemErrorName, report } = modules;
  const INTERVAL = 100;
  const ANSWER_TIMEOUT = 5000;
  const getServer = cluster._getServer;
  // A child process of the app also loads this code, but it is not in the cluster.
  if (!getServer) return;

  type Entry = { server: ListeningServer; query: Query; handle: Handle; backlog: number };
  const waiting = new Set<Entry>();
  let healthy = false;
  let checking = false;

  /** A handle for a server that waits. It accepts nothing, and keeps the process alive. */
  function hold(server: ListeningServer, query: Query): Handle {
    // It does nothing, but Node.js does not exit while it waits.
    const timer = setInterval(Boolean, 2 ** 30);
    const handle: Handle = {
      listen(backlog) {
        entry.backlog = backlog;
        return 0;
      },
      close() {
        clearInterval(timer);
        waiting.delete(entry);
      },
      ref: () => timer.ref(),
      unref: () => timer.unref(),
    };
    if (typeof query.port === 'number' && query.port >= 0) {
      // For `server.address()`, which many apps print once they listen.
      handle.getsockname = (out: object) => {
        const address = query.address ?? '::';
        const family = net.isIPv4(address) ? 'IPv4' : 'IPv6';
        Object.assign(out, { address, family, port: query.port });
        return 0;
      };
    }
    const entry: Entry = { server, query, handle, backlog: 0 };
    waiting.add(entry);
    return handle;
  }

  /** Both ends of a new TCP connection. No other program can take its place. */
  async function connect(): Promise<[client: Socket, accepted: Socket]> {
    const listener = net.createServer({ allowHalfOpen: true });
    const { promise, resolve, reject } = Promise.withResolvers<[Socket, Socket]>();
    const accepted = new Set<Socket>();
    let client: Socket | undefined;
    const match = (): void => {
      for (const socket of accepted) {
        // The client has no port until it is connected.
        if (!client || socket.remotePort !== client.localPort) continue;
        accepted.delete(socket);
        resolve([client, socket]);
      }
    };
    listener.on('error', reject);
    listener.on('connection', (socket) => {
      accepted.add(socket);
      match();
    });
    // `exclusive`: this server is not in the cluster.
    listener.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => {
      const { port } = listener.address() as { port: number };
      client = net.connect({ host: '127.0.0.1', port }, match);
      client.on('error', reject);
    });
    try {
      return await promise;
    } finally {
      listener.close();
      for (const socket of accepted) socket.destroy();
    }
  }

  /** Give a connection to the server, as if it came from its port. Returns why the answer is not good. */
  async function ask(server: ListeningServer, port: number | null): Promise<string | undefined> {
    const [client, accepted] = await connect();
    try {
      return await new Promise((resolve) => {
        const timer = setTimeout(
          () => resolve(`no answer in ${ANSWER_TIMEOUT / 1000} s`),
          ANSWER_TIMEOUT,
        );
        const fail = (error: Error): void => {
          clearTimeout(timer);
          resolve(error.message);
        };
        const socket =
          server instanceof tls.Server
            ? tls.connect({ socket: client, rejectUnauthorized: false, servername: 'localhost' })
            : client;
        const host = typeof port === 'number' && port > 0 ? `localhost:${port}` : 'localhost';
        const request = http.request({
          path: check.path,
          headers: { host, 'user-agent': 'handover', accept: '*/*', connection: 'close' },
          createConnection: () => socket,
        });
        request.on('response', (response) => {
          const status = response.statusCode!;
          response.on('error', fail);
          response.on('end', () => {
            clearTimeout(timer);
            resolve(status >= 200 && status < 300 ? undefined : `status ${status}`);
          });
          response.resume();
        });
        request.on('error', fail);
        request.end();
        server.emit('connection', accepted);
      });
    } finally {
      client.destroy();
    }
  }

  /** Ask the cluster for each port, then give its handle to the server that waits. */
  function open(): void {
    healthy = true;
    const relays: EventEmitter[] = [];
    let left = waiting.size;
    let failed = false;
    for (const { server, query, handle, backlog } of waiting) {
      // `_getServer()` waits for the event `listening`, which the server has already sent.
      const relay = Object.assign(new EventEmitter(), {
        _handle: null,
        address: () => server.address(),
        _getServerData: server._getServerData?.bind(server),
        _setServerData: server._setServerData?.bind(server),
      });
      relays.push(relay);
      getServer!.call(cluster, relay, query, (error, real) => {
        left -= 1;
        if (server._handle !== handle) {
          // The app closed it in the meantime.
          real?.close();
        } else if (error || !real) {
          failed = true;
          const code = getSystemErrorName(error);
          const { address, port } = query;
          const text = `listen ${code}: ${address ?? '::'}:${port}`;
          server.emit('error', Object.assign(new Error(text), { code, errno: error, port }));
        } else {
          real.onconnection = handle.onconnection;
          // The link from the handle to its server: the cluster closes the server with it.
          for (const key of Object.getOwnPropertySymbols(handle)) real[key] = handle[key];
          server._handle = real;
          if (server._unref) real.unref();
          real.listen(backlog);
          handle.close();
        }
        // The supervisor retires the previous version at the first `listening`: every port must be open.
        if (left === 0 && !failed) for (const one of relays) one.emit('listening');
      });
    }
  }

  async function checkUntilHealthy(): Promise<void> {
    if (checking) return;
    checking = true;
    let last: string | undefined;
    const tell = (state: string): void => {
      if (state !== last) report(state);
      last = state;
    };
    /* oxlint-disable no-await-in-loop -- one request at a time */
    for (;;) {
      await new Promise((resolve) => {
        setTimeout(resolve, INTERVAL);
      });
      if (waiting.size === 0) break;
      const entries = [...waiting].filter(
        ({ server, query }) =>
          (server instanceof http.Server || server instanceof https.Server) &&
          (check.port === undefined || check.port === query.port),
      );
      if (entries.length === 0) {
        tell(`no HTTP server${check.port === undefined ? '' : ` on port ${check.port}`}`);
      }
      for (const entry of entries) {
        const problem = await ask(entry.server, entry.query.port).catch(String);
        if (!waiting.has(entry)) continue;
        if (problem === undefined) {
          open();
          return;
        }
        tell(problem);
      }
    }
    /* oxlint-enable no-await-in-loop */
    checking = false;
  }

  cluster._getServer = (server, query, callback) => {
    if (healthy || !(server instanceof net.Server)) {
      getServer.call(cluster, server, query, callback);
      return;
    }
    callback(0, hold(server, query));
    void checkUntilHealthy();
  };
}
