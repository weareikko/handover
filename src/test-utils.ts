import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WorkerLike } from './supervisor.js';

export const makeDirectory = (): string => mkdtempSync(join(tmpdir(), 'handover-'));

/** A `node:cluster` worker without a process. */
export class FakeWorker extends EventEmitter implements WorkerLike {
  static #pid = 1000;
  readonly signals: string[] = [];
  connected = true;
  /** Exit as soon as it gets SIGTERM, like an app that stops well. */
  obedient = true;
  readonly process: { pid: number | undefined; kill: (signal: NodeJS.Signals) => boolean };

  constructor() {
    super();
    FakeWorker.#pid += 1;
    this.process = {
      pid: FakeWorker.#pid,
      kill: (signal) => {
        this.signals.push(signal);
        if (signal === 'SIGKILL' || this.obedient) this.exit(null, signal);
        return true;
      },
    };
  }

  isConnected(): boolean {
    return this.connected;
  }

  disconnect(): void {
    this.connected = false;
  }

  listen(): void {
    this.emit('listening');
  }

  exit(code: number | null, signal: string | null = null): void {
    this.connected = false;
    this.emit('exit', code, signal);
  }
}
