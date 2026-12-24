import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { format, record, type Trace } from './record.js';

/** `npm run proofs` sets this directory: the test then writes the traces for `Replay.lean`. */
const directory = process.env.HANDOVER_TRACES;
const firstSeed = Number(process.env.HANDOVER_SEED ?? 1);
const count = Number(process.env.HANDOVER_TRACE_COUNT ?? (directory ? 5000 : 300));

const has = (trace: Trace, effect: string): boolean =>
  trace.steps.some(({ effects }) => effects.some((value) => value.startsWith(effect)));

/** A reload that reports a failure after a round that succeeded. */
function failsAfterSuccess({ steps }: Trace): boolean {
  let replaced = false;
  for (const effect of steps.flatMap(({ effects }) => effects)) {
    if (effect === 'round ok') replaced = true;
    if (effect === 'reload failed replaced' && replaced) return true;
    if (effect.startsWith('reload ')) replaced = false;
  }
  return false;
}

/** A stop when a process already has its SIGTERM, and still lives. */
function stopsAfterSigterm({ steps }: Trace): boolean {
  const signaled = new Set<string>();
  for (const { event, effects } of steps) {
    if (event === 'stop' && signaled.size > 0) return true;
    const [name, id] = event.split(' ');
    if (name === 'exit') signaled.delete(id!);
    for (const effect of effects) {
      if (effect.startsWith('SIGTERM ')) signaled.add(effect.slice('SIGTERM '.length));
    }
  }
  return false;
}

/** A replacement from before a reload serves the app, then leaves when a newer process listens. */
function standsIn({ steps }: Trace): boolean {
  const forked = new Set<string>();
  let previous = new Set<string>();
  const standIns = new Set<string>();
  for (const { event, effects } of steps) {
    if (event === 'stop' || effects.some((effect) => effect.startsWith('end '))) return false;
    const [name, id] = event.split(' ');
    if (name === 'listening') {
      if ([...standIns].some((worker) => effects.includes(`disconnect ${worker}`))) return true;
      if (previous.has(id!) && effects.length === 0) standIns.add(id!);
    }
    for (const effect of effects) {
      if (effect.startsWith('fork ')) forked.add(effect.slice('fork '.length));
    }
    if (effects.includes('reload ok')) {
      previous = new Set(forked);
      standIns.clear();
    }
  }
  return false;
}

/** A replacement does not run the version that the last `locate()` of a start found. */
function ignoresLink({ steps }: Trace): boolean {
  let found: string | undefined;
  for (const { effects } of steps) {
    for (const effect of effects) {
      const [name, first, version] = effect.split(' ');
      if (name === 'locate' && first !== 'failed') found = first;
      if (
        name === 'runs' &&
        version !== found &&
        !effects.some((item) => item.startsWith('gone'))
      ) {
        return true;
      }
    }
  }
  return false;
}

/** A stop between the start of a reload and its result. */
function stopsDuringReload({ steps }: Trace): boolean {
  let reloading = false;
  for (const { event, effects } of steps) {
    if (reloading && event === 'stop') return true;
    if (event === 'request' && effects.length > 0) reloading = true;
    if (effects.some((effect) => effect.startsWith('reload '))) reloading = false;
  }
  return false;
}

const cases: Record<string, (trace: Trace) => boolean> = {
  'successful reload': (trace) => has(trace, 'reload ok'),
  'failed reload': (trace) => has(trace, 'reload failed'),
  'failed reload after a successful round': failsAfterSuccess,
  'crash of a process in service': (trace) => has(trace, 'crashed'),
  'replacement that does not start': (trace) => has(trace, 'replace failed'),
  'first start that fails': (trace) => has(trace, 'start failed'),
  'failed reload after a process listened': ({ steps }) =>
    steps.some(
      ({ effects }) =>
        effects.some((effect) => effect.startsWith('round failed')) &&
        effects.some((effect) => effect.endsWith('drain')),
    ),
  'first start that fails after a process listened': ({ steps }) =>
    steps.some(
      ({ effects }) =>
        effects.includes('start failed') && effects.some((effect) => effect.endsWith('drain')),
    ),
  'fork that throws': (trace) => trace.throws.length > 0,
  'broken link': (trace) => has(trace, 'locate failed'),
  'replacement that does not run the version of the link': ignoresLink,
  'replacement of a version that is gone': ({ steps }) =>
    steps.some(({ effects }) => effects.some((effect) => effect.startsWith('gone'))),
  'process that the system cannot run': ({ steps }) =>
    steps.some(({ event }) => event.startsWith('spawnError')),
  SIGKILL: (trace) => has(trace, 'SIGKILL'),
  'full stop with code 0': (trace) => has(trace, 'end 0'),
  'full stop with code 1': (trace) => has(trace, 'end 1'),
  'stop during a reload': stopsDuringReload,
  'stop after the SIGTERM of a process': stopsAfterSigterm,
  'replacement that serves until the last code starts again': standsIn,
  'replacement that arrives after a reload': ({ steps }) =>
    steps.some(
      ({ event, effects }) =>
        event.startsWith('listening') &&
        effects.some((effect) => effect.endsWith('drain')) &&
        !effects.some((effect) => /^(round|start) /.test(effect)),
    ),
};

/** Change the first text that `pattern` finds. */
const corrupt = (text: string, pattern: RegExp, replacement: string): string => {
  const result = text.replace(pattern, replacement);
  if (result === text) throw new Error(`no trace has ${pattern}`);
  return result;
};

describe('record', () => {
  it('reaches the cases that matter, and writes the traces when asked', async () => {
    const traces: Trace[] = [];
    // oxlint-disable-next-line no-await-in-loop -- the traces share the global clock
    for (let index = 0; index < count; index += 1) traces.push(await record(firstSeed + index));
    const counts = Object.fromEntries(
      Object.entries(cases).map(([name, test]) => [name, traces.filter(test).length]),
    );
    const text = traces.map(format).join('');
    expect(text).not.toContain('unknown');

    if (directory) {
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, 'traces.txt'), text);
      // The replay must refuse each of these files.
      const wrong = {
        signal: corrupt(text, /disconnect (\d+)/, 'SIGTERM $1'),
        order: corrupt(text, /(disconnect \d+);(arm \d+ drain)/, '$2;$1'),
        fork: corrupt(text, /;fork \d+/, ''),
        result: corrupt(text, /reload failed/, 'reload ok'),
        service: corrupt(text, /reload failed replaced/, 'reload failed'),
        version: corrupt(text, /runs (\d+) \d+/, 'runs $1 999'),
        timer: corrupt(text, /\|(\d+),\d+\n/, '|$1\n'),
      };
      for (const [name, value] of Object.entries(wrong)) {
        writeFileSync(join(directory, `wrong-${name}.txt`), value);
      }
      const events = traces.reduce((sum, { steps }) => sum + steps.length, 0);
      console.log(`Seeds ${firstSeed} to ${firstSeed + count - 1}: ${events} events.`);
      console.log('Number of traces with each case:', counts);
    }
    expect(Object.entries(counts).filter(([, number]) => number <= count / 100)).toEqual([]);
  });

  it('gives the same trace for the same seed', async () => {
    expect(await record(42)).toEqual(await record(42));
  });
});
