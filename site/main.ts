import {
  count,
  DEFAULTS,
  DEPLOY,
  draw,
  DURATION,
  type Method,
  type Options,
  position,
  type Run,
  simulate,
} from './scene.js';

/** Seconds of the demo for one second of the reader. */
const SPEED = 1.7;
const METHODS: Method[] = ['handover', 'restart'];

const demo = document.querySelector<HTMLElement>('#demo')!;
const form = demo.querySelector<HTMLFormElement>('form')!;
const time = demo.querySelector<HTMLInputElement>('#time')!;
const play = demo.querySelector<HTMLButtonElement>('#play')!;
const status = demo.querySelector<HTMLElement>('#status')!;
const still = window.matchMedia('(prefers-reduced-motion: reduce)');

const heats = METHODS.map((method) => {
  const element = demo.querySelector<HTMLElement>(`[data-method="${method}"]`)!;
  return {
    method,
    track: element.querySelector<HTMLElement>('.track')!,
    served: element.querySelector<HTMLElement>('.count-served')!,
    lost: element.querySelector<HTMLElement>('.count-lost')!,
    result: element.querySelector<HTMLElement>('.result')!,
    run: simulate(method, DEFAULTS) as Run,
  };
});

let now = DURATION;
let frame = 0;
let previous = 0;

function options(): Options {
  const data = new FormData(form);
  return {
    release: data.get('release') === 'crashes' ? 'crashes' : 'starts',
    boot: Number(data.get('boot')),
    long: data.has('long'),
  };
}

function show(next: number): void {
  now = Math.min(next, DURATION);
  time.value = String(now);
  time.setAttribute('aria-valuetext', `${now.toFixed(1)} seconds`);
  const done = now >= DURATION;
  for (const heat of heats) {
    const { served, lost } = count(heat.run, now);
    heat.served.textContent = String(served);
    heat.lost.textContent = String(lost);
    heat.lost.parentElement!.classList.toggle('bad', lost > 0);
    heat.result.classList.toggle('visible', done);
    const width = heat.track.clientWidth;
    heat.track.style.setProperty('--now', `${position(now, width)}px`);
    heat.track.classList.toggle('done', done);
  }
}

function redraw(): void {
  const current = options();
  demo.querySelector('#boot-value')!.textContent = `${current.boot} s`;
  for (const heat of heats) {
    heat.run = simulate(heat.method, current);
    heat.track.innerHTML = draw(heat.method, current, heat.track.clientWidth);
    heat.track.style.setProperty('--deploy', `${position(DEPLOY, heat.track.clientWidth)}px`);
    heat.result.textContent = heat.run.result;
  }
  show(now);
}

function stop(): void {
  cancelAnimationFrame(frame);
  frame = 0;
  play.textContent = now >= DURATION ? 'Run again' : 'Continue';
}

function announce(): void {
  status.textContent = `handover reload: ${heats[0]!.run.result} Plain restart: ${heats[1]!.run.result}`;
}

function tick(stamp: number): void {
  show(now + ((stamp - previous) / 1000) * SPEED);
  previous = stamp;
  if (now < DURATION) {
    frame = requestAnimationFrame(tick);
  } else {
    stop();
    announce();
  }
}

function start(from: number): void {
  cancelAnimationFrame(frame);
  // Without motion, the complete picture is the result.
  if (still.matches) {
    show(DURATION);
    stop();
    announce();
    return;
  }
  status.textContent = '';
  show(from);
  play.textContent = 'Pause';
  previous = performance.now();
  frame = requestAnimationFrame(tick);
}

play.addEventListener('click', () => {
  if (frame) stop();
  else start(now >= DURATION ? 0 : now);
});

time.addEventListener('input', () => {
  if (frame) stop();
  show(Number(time.value));
  stop();
});

form.addEventListener('submit', (event) => event.preventDefault());
form.addEventListener('input', () => {
  redraw();
  start(0);
});

let width = 0;
new ResizeObserver(() => {
  if (heats[0]!.track.clientWidth === width) return;
  width = heats[0]!.track.clientWidth;
  redraw();
}).observe(heats[0]!.track);

redraw();
stop();
if (!still.matches) {
  const seen = new IntersectionObserver(
    ([entry]) => {
      if (!entry?.isIntersecting) return;
      seen.disconnect();
      if (!frame) start(0);
    },
    { threshold: 0.5 },
  );
  seen.observe(heats[0]!.track);
}

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-copy]')) {
  const label = button.textContent;
  const target = document.getElementById(button.dataset.copy!)!;
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(target.textContent.trim());
      button.textContent = 'Copied';
      setTimeout(() => (button.textContent = label), 1600);
    } catch {
      // Without access to the clipboard, select the text so that the reader can copy it.
      window.getSelection()?.selectAllChildren(target);
    }
  };
  button.addEventListener('click', () => void copy());
}

const tabs = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
function select(tab: HTMLButtonElement): void {
  for (const other of tabs) {
    const active = other === tab;
    other.setAttribute('aria-selected', String(active));
    other.tabIndex = active ? 0 : -1;
    document.getElementById(other.getAttribute('aria-controls')!)!.hidden = !active;
  }
}
tabs.forEach((tab, index) => {
  tab.addEventListener('click', () => select(tab));
  tab.addEventListener('keydown', (event) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    const next = tabs[(index + step + tabs.length) % tabs.length]!;
    select(next);
    next.focus();
  });
});
