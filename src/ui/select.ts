import { openMenu, type MenuItem } from './menu';

/**
 * Vellum-style drop-down lists. A native <select> can't be styled when open,
 * so it stays hidden (it still holds the value, fires `change` and submits
 * with its form) and a button opens a Rastrum menu instead.
 */

const buttons = new WeakMap<HTMLSelectElement, HTMLButtonElement>();

export function enhanceSelect(select: HTMLSelectElement): HTMLButtonElement {
  const existing = buttons.get(select);
  if (existing) return existing;
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'vselect';
  b.setAttribute('aria-haspopup', 'listbox');
  b.innerHTML = '<span class="vselect-value"></span><svg class="vselect-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5z"/></svg>';
  select.classList.add('native-hidden');
  select.tabIndex = -1;
  select.after(b);
  buttons.set(select, b);
  if (select.id) {
    // Labels that pointed at the select now point at the button.
    for (const l of document.querySelectorAll<HTMLLabelElement>(`label[for="${select.id}"]`)) l.htmlFor = '';
  }
  b.addEventListener('click', () => {
    const items: MenuItem[] = [];
    let index = 0;
    let selectedIndex = -1;
    for (const child of select.children) {
      if (child instanceof HTMLOptGroupElement) {
        items.push({ heading: child.label });
        for (const o of child.querySelectorAll('option')) add(o);
      } else if (child instanceof HTMLOptionElement) add(child);
    }
    function add(o: HTMLOptionElement) {
      if (o.value === select.value) selectedIndex = index;
      index++;
      items.push({
        label: o.textContent ?? '',
        checked: o.value === select.value,
        action: () => {
          if (select.value !== o.value) {
            select.value = o.value;
            refreshSelect(select);
            select.dispatchEvent(new Event('change', { bubbles: true }));
          }
          b.focus();
        },
      });
    }
    openMenu(b, items, { minWidth: b.getBoundingClientRect().width, selectedIndex });
  });
  b.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      b.click();
    }
  });
  refreshSelect(select);
  return b;
}

/** Show the select's current choice on its button (call after changing the value in code). */
export function refreshSelect(select: HTMLSelectElement) {
  const b = buttons.get(select);
  if (!b) return;
  const text = select.selectedOptions[0]?.textContent ?? '';
  b.querySelector('.vselect-value')!.textContent = text;
  b.disabled = select.disabled;
}
