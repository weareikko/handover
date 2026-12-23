const DURATION = 8000;

const root = document.documentElement;
const dark = matchMedia('(prefers-color-scheme: dark)');
const still = matchMedia('(prefers-reduced-motion: reduce)');

const theme = document.querySelector<HTMLButtonElement>('#theme')!;
const again = document.querySelector<HTMLButtonElement>('#again')!;

function isNight(): boolean {
  return root.dataset.theme ? root.dataset.theme === 'dark' : dark.matches;
}

function nameTheme(): void {
  theme.textContent = isNight() ? 'Day' : 'Night';
}

theme.addEventListener('click', () => {
  root.dataset.theme = isNight() ? 'light' : 'dark';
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

/** Each text is in two parts: the answers so far, and the rest, which keeps its place. */
const flows = [...document.querySelectorAll<HTMLElement>('.flow')].map((element) => {
  const text = element.textContent.trim();
  const shown = document.createElement('span');
  const rest = document.createElement('span');
  rest.className = 'rest';
  shown.textContent = text;
  element.replaceChildren(shown, rest);
  return { text, shown, rest };
});

let frame = 0;

function run(): void {
  cancelAnimationFrame(frame);
  const start = performance.now();
  const step = (now: number): void => {
    const progress = Math.min(1, Math.max(0, now - start) / DURATION);
    for (const { text, shown, rest } of flows) {
      const count = Math.round(progress * text.length);
      shown.textContent = text.slice(0, count);
      rest.textContent = text.slice(count);
    }
    if (progress < 1) frame = requestAnimationFrame(step);
  };
  step(start);
}

again.addEventListener('click', run);
function allowMotion(): void {
  again.hidden = still.matches;
}
still.addEventListener('change', allowMotion);
allowMotion();
if (!still.matches) run();
root.classList.remove('wait');
