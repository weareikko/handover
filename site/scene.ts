/**
 * The model and the drawing of the demo. Pure functions: the build draws the
 * first picture into the HTML, and the browser draws the next ones.
 */
export interface Options {
  /** Does the new version start, or does it crash during its start? */
  release: 'starts' | 'crashes';
  /** Time that the app needs before it listens, in seconds. */
  boot: number;
  /** Add one connection that stays open, like a WebSocket. */
  long: boolean;
}

export type Method = 'handover' | 'restart';

type State = 'starting' | 'serving' | 'finishing';

interface Segment {
  lane: 0 | 1;
  state: State;
  from: number;
  to: number;
  /** The process fails at the end of this segment. */
  crash?: boolean;
}

interface Request {
  at: number;
  end: number;
  lane: 0 | 1;
  lost: boolean;
}

interface Traffic {
  lane: 0 | 1;
  from: number;
  to: number;
}

export interface Run {
  segments: Segment[];
  traffic: Traffic[];
  requests: Request[];
  /** The long connection: when it is cut, or null when it stays open. */
  long: { cut: number | null } | null;
  result: string;
}

export const DURATION = 12;
export const DEPLOY = 2.5;
/** The demo uses `--drain-timeout 3`, so that the picture stays short. */
const DRAIN = 3;
const LONG_START = 0.6;
/** Time that the old process of a plain restart takes to stop. */
const STOP = 0.4;

export const DEFAULTS: Options = { release: 'starts', boot: 2, long: false };

/** Always the same requests, so that both methods get the same traffic. */
const ARRIVALS = Array.from({ length: 72 }, (_, index) => {
  const noise = Math.abs(Math.sin(index * 12.9898) * 43758.5453) % 1;
  return { at: 0.12 + index * 0.16 + noise * 0.09, time: 0.08 + noise * 0.22 };
});

function processes(method: Method, { release, boot }: Options): Pick<Run, 'segments' | 'traffic'> {
  const broken = release === 'crashes';
  const failure = boot * 0.6;
  if (method === 'handover') {
    if (broken) {
      return {
        segments: [
          { lane: 0, state: 'serving', from: 0, to: DURATION },
          { lane: 1, state: 'starting', from: DEPLOY, to: DEPLOY + failure, crash: true },
        ],
        traffic: [{ lane: 0, from: 0, to: DURATION }],
      };
    }
    const listens = DEPLOY + boot;
    return {
      segments: [
        { lane: 0, state: 'serving', from: 0, to: listens },
        { lane: 0, state: 'finishing', from: listens, to: listens + 1 },
        { lane: 1, state: 'starting', from: DEPLOY, to: listens },
        { lane: 1, state: 'serving', from: listens, to: DURATION },
      ],
      traffic: [
        { lane: 0, from: 0, to: listens },
        { lane: 1, from: listens, to: DURATION },
      ],
    };
  }

  const segments: Segment[] = [
    { lane: 0, state: 'serving', from: 0, to: DEPLOY },
    { lane: 0, state: 'finishing', from: DEPLOY, to: DEPLOY + STOP },
  ];
  const starts = DEPLOY + STOP;
  if (broken) {
    // The process manager tries again and again.
    for (let from = starts; from < DURATION; from += failure + 0.5) {
      const to = Math.min(from + failure, DURATION);
      segments.push({ lane: 1, state: 'starting', from, to, crash: to < DURATION });
    }
    return { segments, traffic: [{ lane: 0, from: 0, to: DEPLOY }] };
  }
  segments.push(
    { lane: 1, state: 'starting', from: starts, to: starts + boot },
    { lane: 1, state: 'serving', from: starts + boot, to: DURATION },
  );
  return {
    segments,
    traffic: [
      { lane: 0, from: 0, to: DEPLOY },
      { lane: 1, from: starts + boot, to: DURATION },
    ],
  };
}

export function simulate(method: Method, options: Options): Run {
  const { segments, traffic } = processes(method, options);
  const requests = ARRIVALS.map(({ at, time }): Request => {
    const target = traffic.find(({ from, to }) => at >= from && at < to);
    return { at, end: at + time, lane: target?.lane ?? 0, lost: !target };
  });

  let long: Run['long'] = null;
  if (options.long) {
    const last = traffic[0]!.to;
    if (last === DURATION) long = { cut: null };
    else long = { cut: method === 'handover' ? last + DRAIN : last + STOP };
    // The old process waits for this connection until the end of the drain time.
    const finishing = segments.find(({ state }) => state === 'finishing');
    if (finishing && long.cut !== null) finishing.to = long.cut;
  }

  const lost = requests.filter((request) => request.lost).length;
  const parts = [lost === 0 ? 'No request lost.' : `${lost} of ${requests.length} requests lost.`];
  if (options.release === 'crashes') {
    parts.push(
      method === 'handover'
        ? 'The reload exits with 1 and the old version stays in service.'
        : 'The app stays down until someone acts.',
    );
  }
  if (long) {
    parts.push(
      long.cut === null ? 'The long connection stays open.' : 'The long connection is cut.',
    );
  }
  return { segments, traffic, requests, long, result: parts.join(' ') };
}

export function count({ requests }: Run, time: number): { served: number; lost: number } {
  return {
    served: requests.filter(({ lost, end }) => !lost && end <= time).length,
    lost: requests.filter(({ lost, at }) => lost && at <= time).length,
  };
}

const LANE = 58;
const GUTTER = 40;
const TOP = 1;
export const HEIGHT = LANE * 2 + TOP * 2;
const LABELS: Record<State, string> = {
  starting: 'starting',
  serving: 'in service',
  finishing: 'finishing',
};

/** Horizontal position of a time, for a picture of this width. */
export const position = (time: number, width: number): number =>
  GUTTER + (time / DURATION) * (width - GUTTER);

const cross = (cx: number, cy: number, r: number, name: string): string =>
  `<path class="${name}" d="M${(cx - r).toFixed(1)} ${cy - r}l${2 * r} ${2 * r}m0 ${-2 * r}l${-2 * r} ${2 * r}"/>`;

/** The picture of a complete run. The page hides what is after the current time. */
export function draw(method: Method, options: Options, width: number): string {
  const run = simulate(method, options);
  const x = (time: number): string => position(time, width).toFixed(1);
  const laneTop = (lane: number): number => TOP + lane * LANE;
  const line = (lane: number): number => laneTop(lane) + 34;

  const lanes = [0, 1, 2]
    .map((index) => `<path class="lane" d="M0 ${laneTop(index)}H${width}"/>`)
    .join('');
  const names = ['v1', 'v2']
    .map((name, lane) => `<text class="name" x="4" y="${laneTop(lane) + 38}">${name}</text>`)
    .join('');

  const segments = run.segments
    .map(({ lane, state, from, to, crash }) => {
      const left = position(from, width);
      const size = position(to, width) - left;
      const label = LABELS[state];
      // The line of the traffic comes down here: keep the label next to it.
      const curve = run.traffic[1]?.from === from && run.traffic[0]!.to === from;
      const shift = curve && lane === 1 ? position(0.45, width) - position(0, width) : 0;
      const text =
        size > label.length * 6.4 + 10 + shift
          ? `<text class="state" x="${(left + 7 + shift).toFixed(1)}" y="${laneTop(lane) + 17}">${label}</text>`
          : '';
      const end = crash ? cross(left + size, laneTop(lane) + 34, 6, 'crash') : '';
      return `<rect class="${state}" x="${left.toFixed(1)}" y="${laneTop(lane) + 3}" width="${size.toFixed(1)}" height="${LANE - 6}"/>${text}${end}`;
    })
    .join('');

  // One line for the traffic: it goes to the other lane, or it stops.
  let path = '';
  run.traffic.forEach(({ lane, from, to }, index) => {
    const joined = index > 0 && run.traffic[index - 1]!.to === from;
    path += joined
      ? `C${position(from + 0.35, width).toFixed(1)} ${line(0)} ${position(from, width).toFixed(1)} ${line(lane)} ${position(from + 0.45, width).toFixed(1)} ${line(lane)}`
      : `M${x(from)} ${line(lane)}`;
    path += `H${x(to)}`;
  });

  const requests = run.requests
    .map(({ at, lane, lost }) =>
      lost
        ? cross(position(at, width), line(0), 3.5, 'lost')
        : `<circle class="served" cx="${x(at)}" cy="${line(lane) + 12}" r="2"/>`,
    )
    .join('');

  let long = '';
  if (run.long) {
    const end = run.long.cut ?? DURATION;
    long = `<path class="long" d="M${x(LONG_START)} ${laneTop(0) + 25}H${x(end)}"/>`;
    if (run.long.cut !== null) long += cross(position(end, width), laneTop(0) + 25, 5, 'crash');
  }

  return `<svg viewBox="0 0 ${width} ${HEIGHT}" width="${width}" height="${HEIGHT}" role="img" aria-label="${run.result}">${lanes}${names}<g class="run">${segments}<path class="traffic" d="${path}"/>${long}${requests}</g></svg>`;
}
