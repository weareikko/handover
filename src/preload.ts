import { gate, type HealthCheck } from './health.js';

/**
 * Code loaded in each app process with `--import`.
 *
 * When a process leaves the cluster, Node.js closes its HTTP servers, and
 * `server.close()` destroys the idle connections at once. A connection that has
 * just been accepted counts as idle until its request is read: the client gets
 * a connection reset. One second is enough to read that request.
 *
 * It is a `data:` URL and not a file: `handover` is often installed in a release
 * directory, and a later deploy deletes this directory while `handover` runs.
 */
const CODE = `
import { Server } from 'node:http';
const { closeIdleConnections } = Server.prototype;
Server.prototype.closeIdleConnections = function () {
  setTimeout(() => closeIdleConnections.call(this), 1000).unref();
};
`;

const healthCode = (check: HealthCheck): string => `
import cluster from 'node:cluster';
import { EventEmitter } from 'node:events';
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import * as tls from 'node:tls';
import { getSystemErrorName } from 'node:util';
const report = (state) => {
  if (process.connected) process.send({ handover: state });
};
(${gate.toString()})(
  ${JSON.stringify(check)},
  { cluster, EventEmitter, http, https, net, tls, getSystemErrorName, report },
);
`;

export function preload(health?: HealthCheck): string {
  return `data:text/javascript,${encodeURIComponent(CODE + (health ? healthCode(health) : ''))}`;
}
