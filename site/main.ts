import { frame } from './demo.js';

const root = document.documentElement;
const dark = matchMedia('(prefers-color-scheme: dark)');
const still = matchMedia('(prefers-reduced-motion: reduce)');

const theme = document.querySelector<HTMLButtonElement>('#theme')!;

function isDark(): boolean {
  return root.dataset.theme ? root.dataset.theme === 'dark' : dark.matches;
}

function nameTheme(): void {
  theme.textContent = isDark() ? 'Light' : 'Dark';
}

theme.addEventListener('click', () => {
  root.dataset.theme = isDark() ? 'light' : 'dark';
  try {
    localStorage.setItem('theme', root.dataset.theme);
  } catch {
    // Without storage, the choice lasts as long as the page.
  }
  nameTheme();
});
dark.addEventListener('change', nameTheme);
nameTheme();
theme.hidden = false;

const demo = document.querySelector<HTMLElement>('#demo')!;
const pause = document.querySelector<HTMLButtonElement>('#pause')!;
const all = demo.querySelectorAll('.all');
const half = demo.querySelectorAll('.half');
const dots = [...demo.querySelectorAll('i')];
const paths = [...demo.querySelectorAll('path')];
const versions = [...demo.querySelectorAll<HTMLElement>('.version')];
const steps = [...document.querySelectorAll<HTMLElement>('#steps > li')];

/** Write a text only when it changes. */
function write(element: Element, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}

function show(time: number): void {
  const now = frame(time);
  for (const [index, dot] of dots.entries()) {
    const position = now.dots[index];
    dot.hidden = !position;
    if (!position) continue;
    dot.style.setProperty('--u', position.u.toFixed(4));
    dot.style.setProperty('--v', position.v.toFixed(4));
  }
  for (const [lane, version] of now.versions.entries()) {
    const label = versions[lane]!;
    // A version that leaves keeps its name while it fades.
    if (version.state !== 'gone') {
      write(label.firstElementChild!, version.name);
      write(label.lastElementChild!, version.state);
    }
    if (label.dataset.state !== version.state) {
      label.dataset.state = version.state;
      paths[lane]!.dataset.state = version.state;
    }
  }
  write(all[0]!, String(now.sent));
  write(all[1]!, String(now.answered));
  write(half[0]!, String(now.half.sent));
  write(half[1]!, String(now.half.answered));
  for (const [index, step] of steps.entries()) {
    step.classList.toggle('quiet', now.step >= 0 && index !== now.step);
  }
}

let time = 0;
let last = 0;
let request = 0;
let visible = false;
let paused = false;

function tick(now: number): void {
  // After a pause, the demo continues where it was.
  time += Math.min(0.1, (now - last) / 1000);
  last = now;
  show(time);
  request = requestAnimationFrame(tick);
}

function update(): void {
  cancelAnimationFrame(request);
  pause.hidden = still.matches;
  pause.textContent = paused ? 'Play' : 'Pause';
  if (still.matches || paused || !visible) return;
  last = performance.now();
  request = requestAnimationFrame(tick);
}

pause.addEventListener('click', () => {
  paused = !paused;
  update();
});
still.addEventListener('change', update);
new IntersectionObserver(([entry]) => {
  visible = entry!.isIntersecting;
  update();
}).observe(demo);

if (!still.matches) show(time);
update();
root.classList.remove('wait');
