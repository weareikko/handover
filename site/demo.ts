/**
 * The demo: requests go through the version in service, and a reload replaces it.
 * Everything is a function of the time, in seconds: the build draws one frame into
 * the HTML, the browser draws the others.
 */

/** Between two reloads. */
const PERIOD = 16;
/** In a period: the new version starts, then listens, then the old one leaves. */
const START = 2;
const LISTEN = 5.5;
const LEAVE = LISTEN + 5.4;

/** Between two requests. */
const INTERVAL = 0.42;
/** To reach the version, and to go back. */
const TRAVEL = 1.2;
/** From the start of a request to the choice of a version. */
const CHOICE = 0.3;
/** The old version still has the requests of the last seconds before the new one listens. */
const LAST = 2.6;
/** Requests on the way at the same time, at most. An even number: see `half`. */
export const DOTS = 20;
/** The frame that shows the whole idea. */
export const STILL = LISTEN + 2.1;

/** Both paths fork, run beside their version, and join again. Values are parts of the drawing. */
const FORK = 0.23;
const LANE = 0.37;
const LANES = [0.24, 0.76] as const;

export type State = 'starting' | 'running' | 'finishing' | 'gone';

interface Dot {
  /** Along the flow. */
  u: number;
  /** Across the flow. */
  v: number;
}

export interface Frame {
  /** A request keeps its place in the list, so that a style can apply to one in two. */
  dots: (Dot | undefined)[];
  versions: { name: string; state: State }[];
  /** The current step of the reload, -1 before the first one. */
  step: number;
  sent: number;
  answered: number;
  /** The same counts for one request in two: a narrow screen shows only these. */
  half: { sent: number; answered: number };
}

/** A number from 0 to 1 that is always the same for a request. */
function noise(index: number): number {
  const value = Math.sin(index * 127.1 + 3) * 43758.5453;
  return value - Math.floor(value);
}

function modulo(value: number, by: number): number {
  return ((value % by) + by) % by;
}

function across(u: number, lane: number): number {
  const side = Math.min(u, 1 - u);
  const t = Math.min(1, Math.max(0, (side - FORK) / (LANE - FORK)));
  return 0.5 + ((LANES[lane] ?? 0.5) - 0.5) * t * t * (3 - 2 * t);
}

export function lanePath(lane: number): string {
  const y = (LANES[lane] ?? 0.5) * 100;
  const [a, b, c, d] = [0, 1 / 3, 2 / 3, 1].map((t) => (FORK + (LANE - FORK) * t) * 100);
  return `M0 50H${a}C${b} 50 ${c} ${y} ${d} ${y}H${100 - d!}C${100 - c!} ${y} ${100 - b!} 50 ${100 - a!} 50H100`;
}

/** The number of versions that listened before this time. */
function reloads(time: number): number {
  return Math.max(0, Math.floor((time - LISTEN) / PERIOD) + 1);
}

function request(index: number) {
  const start = index * INTERVAL;
  const chosen = start + CHOICE;
  const version = reloads(chosen);
  const before = LISTEN + version * PERIOD - chosen;
  const arrival = start + TRAVEL;
  const departure =
    before < LAST
      ? LISTEN + version * PERIOD + 1.6 + (1 - before / LAST) * 2.6
      : arrival + 0.4 + noise(index) * 0.9;
  return { start, arrival, departure, end: departure + TRAVEL, lane: version % 2 };
}

function state(version: number, time: number): State {
  const listens = LISTEN + (version - 1) * PERIOD;
  if (version > 0 && time < listens - LISTEN + START) return 'gone';
  if (version > 0 && time < listens) return 'starting';
  if (time < listens + PERIOD) return 'running';
  return time < listens + PERIOD - LISTEN + LEAVE ? 'finishing' : 'gone';
}

export function frame(time: number): Frame {
  const last = Math.floor(time / INTERVAL);
  const dots = Array.from<Dot | undefined>({ length: DOTS });
  for (let index = last - DOTS + 1; index <= last; index++) {
    const { start, arrival, departure, end, lane } = request(index);
    if (time >= end) continue;
    const slot = 0.4 + (modulo(index, 8) / 7) * 0.2;
    const go = Math.min(1, (time - start) / TRAVEL);
    const back = Math.max(0, (time - departure) / TRAVEL);
    const u =
      time < arrival
        ? slot * Math.sin((go * Math.PI) / 2)
        : slot + (1 - slot) * (1 - Math.cos((back * Math.PI) / 2));
    dots[modulo(index, DOTS)] = { u, v: across(u, lane) };
  }

  const current = reloads(time);
  const next = state(current + 1, time) === 'gone' ? current - 1 : current + 1;
  const versions = [current, next]
    .toSorted((a, b) => (Math.abs(a) % 2) - (Math.abs(b) % 2))
    .map((version) => ({
      name: `v${version + 1}`,
      state: version < 0 ? ('gone' as const) : state(version, time),
    }));

  const phase = ((time % PERIOD) + PERIOD) % PERIOD;
  let step = 3;
  if (phase < START) step = time < START ? -1 : 3;
  else if (phase < LISTEN) step = 0;
  else if (phase < LISTEN + 2.4) step = 1;
  else if (phase < LEAVE) step = 2;

  // The counts start at 40, so that they are never negative.
  const sent = last + 40;
  const sentHalf = Math.floor(last / 2) + 40;
  return {
    dots,
    versions,
    step,
    sent,
    answered: sent - dots.filter(Boolean).length,
    half: {
      sent: sentHalf,
      answered: sentHalf - dots.filter((dot, index) => dot && index % 2 === 0).length,
    },
  };
}

function counter(name: string, all: number, half: number): string {
  return `<p class="end">${name}<br /> <span class="all">${all}</span><span class="half">${half}</span></p>`;
}

/** The style that places the dots of a frame, for the build. The security policy accepts no style attribute. */
export function positions(time: number): string {
  return frame(time)
    .dots.map((dot, index) =>
      dot
        ? `#demo i:nth-of-type(${index + 1}){--u:${dot.u.toFixed(4)};--v:${dot.v.toFixed(4)}}`
        : '',
    )
    .join('');
}

/** The HTML of a frame, for the build. The style draws it from left to right, or from top to bottom. */
export function draw(time: number): string {
  const { dots, versions, sent, answered, half } = frame(time);
  return [
    '<svg viewBox="0 0 100 100" preserveAspectRatio="none"><g>',
    ...versions.map(
      (version, lane) => `<path data-state="${version.state}" d="${lanePath(lane)}" />`,
    ),
    '</g></svg>',
    counter('requests', sent, half.sent),
    ...versions.map(
      (version) =>
        `<p class="version" data-state="${version.state}"><b>${version.name}</b> <span>${version.state}</span></p>`,
    ),
    counter('answers', answered, half.answered),
    ...dots.map((dot) => (dot ? '<i></i>' : '<i hidden></i>')),
  ].join('');
}
