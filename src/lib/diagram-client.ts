// Step controls for the build-time diagrams from src/lib/diagram.mjs.
// Without this script a sequence shows every step, a scene its first, and the full narration list stays visible.

const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const en = document.documentElement.lang === 'en';
const PLAY = en ? 'Play' : '播放';
const PAUSE = en ? 'Pause' : '暫停';
/** Time spent on a step while playing: long enough to read its narration. English runs about 2.5 letters per Chinese character. */
const dwell = (text: string) => Math.min(Math.max(text.length * (en ? 50 : 130), 2500), 9000);

function setup(fig: HTMLElement) {
  const steps = [...fig.querySelectorAll<SVGGElement>('.dg-step')];
  const says = [...fig.querySelectorAll<HTMLLIElement>('.dg-says li')];
  const count = fig.querySelector<HTMLElement>('.dg-count');
  const playBtn = fig.querySelector<HTMLButtonElement>('[data-act="play"]');
  const packet = fig.querySelector<SVGCircleElement>('.dg-packet'); // sequence diagrams only
  const canvas = fig.querySelector<HTMLElement>('.dg-canvas');
  if (!steps.length || !count || !playBtn) return;

  const last = steps.length - 1;
  const start = Math.min(Number(fig.dataset.start ?? last), last);
  let cur = start;
  let timer: number | undefined;

  // On a narrow screen the canvas scrolls sideways (the SVG keeps a minimum width so its text stays
  // readable): bring the current step into view when it is outside.
  function follow(i: number, instant = false) {
    if (!canvas || canvas.scrollWidth <= canvas.clientWidth) return;
    const box = canvas.getBoundingClientRect();
    const r = steps[i].getBoundingClientRect();
    if (!r.width || (r.left >= box.left && r.right <= box.right)) return;
    // Centre a step that fits; a step wider than the canvas starts at its left end, so the story reads from its start.
    const left = canvas.scrollLeft + r.left - box.left + (r.width < box.width - 16 ? r.width / 2 - box.width / 2 : -8);
    canvas.scrollTo({ left, behavior: instant || reduce ? 'auto' : 'smooth' });
  }

  function show(i: number, animate: boolean) {
    cur = i;
    steps.forEach((g, j) => {
      g.classList.toggle('is-todo', j > i);
      g.classList.toggle('is-now', j === i);
    });
    says.forEach((li, j) => li.classList.toggle('is-now', j === i));
    count!.textContent = `${i + 1} / ${steps.length}`;
    if (animate) follow(i);

    if (!packet) return;
    packet.getAnimations().forEach((a) => a.cancel());
    const { x1, x2, y } = steps[i].dataset;
    if (!animate || reduce || x1 === undefined) return;
    const run = packet.animate(
      [
        { transform: `translate(${x1}px, ${y}px)`, opacity: 1 },
        { transform: `translate(${x2}px, ${y}px)`, opacity: 1 },
      ],
      { duration: 700, easing: 'ease-in-out' },
    );
    const burst = steps[i].querySelector<SVGCircleElement>('.dg-burst');
    if (burst) {
      run.onfinish = () =>
        burst.animate(
          [
            { transform: 'scale(0.6)', opacity: 0.9 },
            { transform: 'scale(2.6)', opacity: 0 },
          ],
          { duration: 900, easing: 'ease-out' },
        );
    }
  }

  function stop() {
    window.clearTimeout(timer);
    timer = undefined;
    playBtn!.textContent = PLAY;
  }

  function tick() {
    timer = window.setTimeout(() => {
      if (cur === last) return stop();
      show(cur + 1, true);
      tick();
    }, dwell(says[cur]?.textContent ?? ''));
  }

  function play() {
    if (timer !== undefined) return stop();
    playBtn!.textContent = PAUSE;
    if (cur === last) show(0, true);
    tick();
  }

  fig.querySelector('[data-act="prev"]')?.addEventListener('click', () => {
    stop();
    show(Math.max(cur - 1, 0), true);
  });
  fig.querySelector('[data-act="next"]')?.addEventListener('click', () => {
    stop();
    show(Math.min(cur + 1, last), true);
  });
  playBtn.addEventListener('click', play);

  fig.classList.add('is-live');
  fig.querySelector('.dg-says')?.setAttribute('aria-live', 'polite');
  show(start, false);
  // A wide figure on a phone opens where its first step is, not at the left edge.
  follow(0, true);
  // While the diagram is wider than its canvas, a line under it says the rest is a swipe away.
  if (canvas && 'ResizeObserver' in window) {
    const hint = document.createElement('p');
    hint.className = 'dg-hint';
    hint.textContent = en ? 'Swipe sideways to see the whole diagram' : '左右滑動看完整圖';
    canvas.after(hint);
    new ResizeObserver(() => (hint.hidden = canvas.scrollWidth <= canvas.clientWidth + 1)).observe(canvas);
  }

  // Play once, the first time the diagram scrolls into view.
  if (!reduce && 'IntersectionObserver' in window) {
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect();
          if (timer === undefined && cur === start) play();
        }
      },
      { threshold: 0.6 },
    );
    io.observe(fig);
  }
}

export function initDiagrams() {
  document.querySelectorAll<HTMLElement>('figure.dg').forEach(setup);
}
