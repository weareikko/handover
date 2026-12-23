/**
 * Loaded in each app process with `--import`.
 *
 * When a process leaves the cluster, Node.js closes its HTTP servers, and
 * `server.close()` destroys the idle connections at once. A connection that has
 * just been accepted counts as idle until its request is read: the client gets
 * a connection reset. One second is enough to read that request.
 */
import { Server } from 'node:http';

const GRACE = 1000;
// oxlint-disable-next-line typescript/unbound-method -- called with its server below
const { closeIdleConnections } = Server.prototype;

Server.prototype.closeIdleConnections = function closeIdleConnectionsLater(this: Server): void {
  setTimeout(() => closeIdleConnections.call(this), GRACE).unref();
};
