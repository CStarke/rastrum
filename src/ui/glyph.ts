/**
 * Music-font (Bravura) symbols as toolbar icons. A font glyph's box is much
 * taller than its ink, so as plain text the symbols spill out of their
 * buttons. Here each one is measured by its actual ink and centred in a
 * small SVG that clips to the button.
 */

const BOX = 24; // icon height in px; the viewBox uses the same units

const measurer = document.createElement('canvas').getContext('2d')!;

export function glyphIcon(text: string, fontSize = 20): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.classList.add('glyph');
  svg.setAttribute('aria-hidden', 'true');
  svg.dataset.text = text;
  svg.dataset.size = String(fontSize);
  const t = document.createElementNS('http://www.w3.org/2000/svg', 'text');
  t.setAttribute('font-family', 'Bravura');
  t.setAttribute('font-size', String(fontSize));
  t.textContent = text;
  svg.appendChild(t);
  fit(svg);
  return svg;
}

/** Centre the ink of the glyph in its box (again once the font has loaded). */
function fit(svg: SVGSVGElement) {
  const size = Number(svg.dataset.size);
  measurer.font = `${size}px Bravura`;
  const m = measurer.measureText(svg.dataset.text ?? '');
  const left = -m.actualBoundingBoxLeft;
  const right = m.actualBoundingBoxRight;
  const top = -m.actualBoundingBoxAscent;
  const bottom = m.actualBoundingBoxDescent;
  const inkW = right - left;
  const inkH = bottom - top;
  // A glyph taller than the box is scaled down to fit, never clipped.
  const vbH = Math.max(BOX, inkH + 3);
  const scale = BOX / vbH;
  const vbW = Math.max(BOX / scale, inkW + 6);
  const cx = (left + right) / 2;
  const cy = (top + bottom) / 2;
  svg.setAttribute('viewBox', `${cx - vbW / 2} ${cy - vbH / 2} ${vbW} ${vbH}`);
  svg.setAttribute('width', String(Math.round(vbW * scale)));
  svg.setAttribute('height', String(BOX));
}

export async function fitAllGlyphs() {
  await document.fonts.load('20px Bravura');
  document.querySelectorAll<SVGSVGElement>('svg.glyph').forEach(fit);
}
