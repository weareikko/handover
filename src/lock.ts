import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { writerOf } from './pidfile.js';

const TRIES = 5;

/**
 * Take a lock, and return the function that releases it, or `undefined` when
 * another process has it.
 *
 * Each process writes its own file `<path>.<process ID>`, then looks for the files of
 * the others. Two processes can see each other, and then both step back, but both
 * can never have the lock. The file of a killed process does not count.
 */
export async function lock(path: string): Promise<(() => void) | undefined> {
  const directory = dirname(path);
  const prefix = `${basename(path)}.`;
  const own = `${prefix}${process.pid}`;
  const release = (): void => rmSync(join(directory, own), { force: true });

  /* oxlint-disable no-await-in-loop -- one try after the other */
  for (let attempt = 1; attempt <= TRIES; attempt += 1) {
    writeFileSync(join(directory, own), String(process.pid));
    const others = readdirSync(directory).filter((name) => {
      if (name === own || !name.startsWith(prefix) || !/^\d+$/.test(name.slice(prefix.length))) {
        return false;
      }
      if (writerOf(join(directory, name)) !== undefined) return true;
      rmSync(join(directory, name), { force: true });
      return false;
    });
    if (others.length === 0) return release;
    release();
    if (attempt < TRIES) await delay(50 + Math.random() * 200);
  }
  /* oxlint-enable no-await-in-loop */
  return undefined;
}
