/**
 * Tooltips in Rastrum's style, for anything with a `data-tip` attribute
 * (browser tooltips can't be styled). Shown after a short pause, below the
 * element, or above it near the bottom of the screen.
 */

let tip: HTMLDivElement | null = null;
let timer = 0;
let current: HTMLElement | null = null;
let lastVisible = 0;

function hide() {
  clearTimeout(timer);
  if (tip) lastVisible = performance.now();
  tip?.remove();
  tip = null;
  current = null;
}

function show(el: HTMLElement) {
  const text = el.dataset.tip;
  if (!text) return;
  tip?.remove();
  tip = document.createElement('div');
  tip.className = 'tooltip';
  tip.setAttribute('role', 'tooltip');
  const [main, key] = text.split('|');
  tip.textContent = main;
  if (key) {
    const k = document.createElement('span');
    k.className = 'tooltip-key';
    k.textContent = key;
    tip.appendChild(k);
  }
  (el.closest('dialog, .score-view:fullscreen') ?? document.body).appendChild(tip);
  const r = el.getBoundingClientRect();
  const t = tip.getBoundingClientRect();
  let top = r.bottom + 8;
  if (top + t.height > window.innerHeight - 8) top = r.top - 8 - t.height;
  tip.style.top = `${top}px`;
  tip.style.left = `${Math.max(8, Math.min(r.left + r.width / 2 - t.width / 2, window.innerWidth - t.width - 8))}px`;
}

export function installTooltips() {
  document.addEventListener('pointerover', (e) => {
    const el = (e.target as Element).closest?.<HTMLElement>('[data-tip]') ?? null;
    if (el === current) return;
    hide();
    if (!el || el.classList.contains('open')) return;
    current = el;
    // Once one tooltip is showing, moving along the toolbar shows the next at once.
    timer = window.setTimeout(() => show(el), performance.now() - lastVisible < 300 ? 0 : 450);
  });
  document.addEventListener('pointerdown', () => {
    hide();
    lastVisible = 0;
  }, true);
  document.addEventListener('keydown', hide, true);
  window.addEventListener('blur', hide);
  document.addEventListener('scroll', hide, true);
}
