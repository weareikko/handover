/**
 * The demo: one character for each request, in the order of the answers.
 * The digit is the version of the app that answers. The page shows the first lines only.
 */
const REQUESTS = 1200;
const RELOAD = 300;
/** Answers during which the old version finishes its requests. */
const OVERLAP = 90;

/** The same sequence at each build, so that the page does not change without a reason. */
function sequence(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}

/** A reload to a version that starts. */
export function reloaded(): string {
  const random = sequence(7);
  return Array.from({ length: REQUESTS }, (_, index) =>
    random() < (index - RELOAD) / OVERLAP ? '2' : '1',
  ).join('');
}

/** A reload to a version that does not start: nothing changes. */
export function refused(): string {
  return '1'.repeat(REQUESTS);
}
