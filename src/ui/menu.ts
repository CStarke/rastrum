/**
 * Popup menus in Vellum's style: an elevated surface with a hairline edge.
 * Used for the main menu and for drop-down lists (see select.ts).
 */

export type MenuItem =
  | {
      label: string;
      shortcut?: string;
      checked?: boolean;
      disabled?: boolean;
      icon?: string; // inline SVG
      action: () => void;
    }
  | { divider: true }
  | { heading: string };

let open: { el: HTMLElement; anchor: HTMLElement; close: () => void } | null = null;

export function closeMenu() {
  open?.close();
}

export const menuIsOpen = () => !!open;

/** Open a menu under (or over) an anchor. Calling again on the same anchor closes it. */
export function openMenu(anchor: HTMLElement, items: MenuItem[], opts: { minWidth?: number; selectedIndex?: number } = {}) {
  if (open?.anchor === anchor) {
    closeMenu();
    return;
  }
  closeMenu();
  const el = document.createElement('div');
  el.className = 'menu';
  el.setAttribute('role', 'menu');
  const buttons: HTMLButtonElement[] = [];
  let focusIndex = -1;
  items.forEach((item) => {
    if ('divider' in item) {
      el.appendChild(Object.assign(document.createElement('div'), { className: 'menu-divider' }));
      return;
    }
    if ('heading' in item) {
      el.appendChild(Object.assign(document.createElement('div'), { className: 'menu-heading', textContent: item.heading }));
      return;
    }
    const b = document.createElement('button');
    b.className = 'menu-item';
    b.setAttribute('role', item.checked === undefined ? 'menuitem' : 'menuitemcheckbox');
    if (item.checked !== undefined) b.setAttribute('aria-checked', String(item.checked));
    b.disabled = !!item.disabled;
    b.innerHTML = `<span class="menu-check">${item.checked ? CHECK : item.icon ?? ''}</span><span class="menu-label"></span><span class="menu-key"></span>`;
    b.querySelector('.menu-label')!.textContent = item.label;
    b.querySelector('.menu-key')!.textContent = item.shortcut ?? '';
    b.addEventListener('click', () => {
      closeMenu();
      item.action();
    });
    b.addEventListener('pointermove', () => b.focus({ preventScroll: true }));
    if (item.checked) focusIndex = buttons.length;
    buttons.push(b);
    el.appendChild(b);
  });
  if (opts.minWidth) el.style.minWidth = `${opts.minWidth}px`;
  (anchor.closest('dialog, .score-view:fullscreen') ?? document.body).appendChild(el);

  // Place it below the anchor, flipping up or sliding left to stay on screen.
  const r = anchor.getBoundingClientRect();
  const m = el.getBoundingClientRect();
  let top = r.bottom + 4;
  const maxH = window.innerHeight - 16;
  if (top + m.height > maxH && r.top - 4 - m.height > 8) top = r.top - 4 - m.height;
  top = Math.max(8, Math.min(top, window.innerHeight - 8 - Math.min(m.height, maxH)));
  el.style.maxHeight = `${maxH - top + 8}px`;
  el.style.top = `${top}px`;
  el.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - m.width - 8))}px`;

  const start = opts.selectedIndex ?? focusIndex;
  const focusAt = (i: number) => {
    const enabled = buttons.filter((b) => !b.disabled);
    if (!enabled.length) return;
    const b = enabled[(i + enabled.length) % enabled.length];
    b.focus();
    b.scrollIntoView({ block: 'nearest' });
  };
  if (start >= 0) {
    buttons[start]?.focus();
    buttons[start]?.scrollIntoView({ block: 'center' });
  } else el.focus();
  el.tabIndex = -1;

  const onKey = (e: KeyboardEvent) => {
    const enabled = buttons.filter((b) => !b.disabled);
    const i = enabled.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') closeMenu();
    else if (e.key === 'ArrowDown') focusAt(i + 1);
    else if (e.key === 'ArrowUp') focusAt(i < 0 ? -1 : i - 1);
    else if (e.key === 'Home') focusAt(0);
    else if (e.key === 'End') focusAt(-1);
    else if (e.key === 'Tab') closeMenu();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const onDown = (e: PointerEvent) => {
    if (!el.contains(e.target as Node) && !anchor.contains(e.target as Node)) closeMenu();
  };
  const onAway = () => closeMenu();
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('pointerdown', onDown, true);
  window.addEventListener('resize', onAway);
  window.addEventListener('blur', onAway);
  anchor.classList.add('open');
  anchor.setAttribute('aria-expanded', 'true');

  open = {
    el,
    anchor,
    close: () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('resize', onAway);
      window.removeEventListener('blur', onAway);
      anchor.classList.remove('open');
      anchor.setAttribute('aria-expanded', 'false');
      el.remove();
      open = null;
    },
  };
}

const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>';
