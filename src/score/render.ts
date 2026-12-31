import {
  Accidental, Articulation as VFArticulation, BarlineType, Beam, Dot, Formatter, Renderer,
  Stave, StaveConnector, StaveNote, StaveTie, Stem, Stroke, Tremolo, Tuplet, Voice, VoiceMode,
} from 'vexflow/bravura';
import {
  changeAt, diatonic, eventTicks, keyAt, keyAlter, midiOf, tempoAt, timeSigAt,
  type Event, type Hairpin, type NoteHead, type Pitch, type Score,
} from './model';
import { displayFor, toDisplay, type Display, type Loc } from './edit';
import { kitSound, type Clef } from './instruments';

const INK = '#2A1F17';
/** Notes the instrument can't play. */
const OUT_OF_RANGE = '#B4442E';

/** Playable range of each instrument (MIDI keys), set by the editor. */
export type Ranges = Record<string, [number, number]>;

const VF_DUR: Record<string, string> = { w: 'w', h: 'h', q: 'q', '8': '8', '16': '16', '32': '32' };
const VF_ART: Record<string, string> = { staccato: 'a.', accent: 'a>', tenuto: 'a-', marcato: 'a^' };
/** SMuFL dynamics glyphs (Bravura): p m f r s z. */
const DYN_GLYPH: Record<string, string> = { p: '\uE520', m: '\uE521', f: '\uE522', r: '\uE523', s: '\uE524', z: '\uE525' };
export const dynamicGlyphs = (d: string) => [...d].map((c) => DYN_GLYPH[c] ?? c).join('');

/** The top staff line of each clef (for placing notes and reading clicks). */
const TOP_LINE: Record<Clef, Pitch> = {
  treble: { step: 'F', octave: 5, alter: 0 },
  percussion: { step: 'F', octave: 5, alter: 0 },
  bass: { step: 'A', octave: 3, alter: 0 },
  alto: { step: 'G', octave: 4, alter: 0 },
  tenor: { step: 'E', octave: 4, alter: 0 },
};

/** A selected range to mark: its staves, and from and to as [bar, tick] (to is just after it). */
export interface HighlightRange {
  staves: [number, number][];
  from: [number, number];
  to: [number, number];
}

/** Where things landed, for clicks, highlighting and the playback cursor. */
export interface StaffHit {
  part: number;
  staff: number;
  measure: number;
  x0: number;
  x1: number;
  topLineY: number;
  spacing: number;
  clef: Clef;
  display: Display;
  events: { tick: number; x: number; el?: SVGElement }[];
}

export interface SystemInfo {
  div: HTMLDivElement;
  svg: SVGSVGElement;
  width: number;
  height: number;
  firstMeasure: number;
  lastMeasure: number;
  staffs: StaffHit[];
  /** Per measure: [tick, x] points across all staves, for a moving playback cursor. */
  timeline: Map<number, { x0: number; x1: number; points: [number, number][] }>;
  top: number;
  bottom: number;
  /** Each staff's notes, with where they are, and its bottom line: for slurs and hairpins that cross segments. */
  lines: Line;
  bottoms: number[];
}

/** A drawn note's position, for curves and lines that go round it. */
interface Ext {
  e: Event;
  x: number;
  top: number;
  bottom: number;
  width: number;
  up: boolean;
}
type Line = Ext[][];

interface BuiltStaff {
  part: number;
  staff: number;
  clef: Clef;
  display: Display;
  voice: Voice;
  notes: StaveNote[];
  events: Event[];
  ticks: number[];
  beams: Beam[];
  tuplets: Tuplet[];
  minLine: number;
  maxLine: number;
  marksAbove: boolean;
  marksBelow: boolean;
  pedalBelow: boolean;
}

interface BuiltMeasure {
  staffs: BuiltStaff[];
  formatter: Formatter;
  minWidth: number;
}

/** What carries over a barline on one staff: a tremolo marking, ties, and slurs and hairpins still going. */
interface StaffState {
  tremolo: boolean;
  tiedIn: number[];
  slur: boolean;
  hairpin: Hairpin | null;
  pedal: boolean;
}
const freshState = (): StaffState => ({ tremolo: false, tiedIn: [], slur: false, hairpin: null, pedal: false });
const copyState = (c: StaffState): StaffState => ({ ...c, tiedIn: [...c.tiedIn] });

const headKey = (n: NoteHead, kit: boolean) => (kit ? n.sound ?? 0 : diatonic(n.pitch) * 100 + n.pitch.alter);

/** Advance a staff's carried state through one event (shared by layout and drawing so they agree). */
function stepState(st: StaffState, e: Event, kit: boolean) {
  if (e.technique === 'trem.') st.tremolo = true;
  if (e.technique === 'ord.' || e.technique === 'arco' || e.technique === 'pizz.') st.tremolo = false;
  st.tiedIn = e.rest ? [] : e.notes.filter((n) => n.tie).map((n) => headKey(n, kit));
  if (e.slurEnd) st.slur = false;
  if (e.slurStart) st.slur = true;
  if (e.hairpinEnd) st.hairpin = null;
  if (e.hairpin) st.hairpin = e.hairpin;
  if (e.pedal) st.pedal = true;
  if (e.pedalEnd) st.pedal = false;
}

/** Accidental state through a measure: what each staff position currently sounds as. */
function accidentalFor(p: Pitch, state: Map<string, number>, keyFifths: number): string | null {
  const id = `${p.step}${p.octave}`;
  const current = state.has(id) ? state.get(id)! : keyAlter(keyFifths, p.step);
  state.set(id, p.alter);
  if (current === p.alter) return null;
  return p.alter === 0 ? 'n' : p.alter === 1 ? '#' : p.alter === -1 ? 'b' : p.alter === 2 ? '##' : 'bb';
}

function vfKey(p: Pitch, head?: 'x'): string {
  const acc = p.alter === 1 ? '#' : p.alter === -1 ? 'b' : p.alter === 2 ? '##' : p.alter === -2 ? 'bb' : '';
  return `${p.step.toLowerCase()}${acc}/${p.octave}${head === 'x' ? '/x2' : ''}`;
}

const REST_KEY: Record<Clef, string> = { treble: 'b/4', percussion: 'b/4', bass: 'd/3', alto: 'c/4', tenor: 'a/3' };

function buildStaff(score: Score, part: number, staff: number, m: number, concert: boolean, incoming: StaffState, ranges: Ranges): BuiltStaff {
  const display = displayFor(score, part, concert, m);
  const kit = !!display.def.kit;
  const clef = display.def.clefs[staff] as Clef;
  const events = score.parts[part].staves[staff][m];
  const st = copyState(incoming);
  const accState = new Map<string, number>();
  const notes: StaveNote[] = [];
  const ticks: number[] = [];
  let minLine = 1;
  let maxLine = 5;
  let marksAbove = false;
  let marksBelow = false;
  let pedalBelow = false;
  let t = 0;
  for (const e of events) {
    ticks.push(t);
    t += eventTicks(e);
    let note: StaveNote;
    if (e.rest) {
      note = new StaveNote({
        keys: [REST_KEY[clef]], duration: `${VF_DUR[e.dur]}r`, dots: e.fullBar ? 0 : e.dots, clef,
        alignCenter: !!e.fullBar,
      });
    } else {
      const heads = e.notes.map((n) => {
        if (kit) {
          const k = kitSound(n.sound);
          return { pitch: k.pos, head: k.head === 'x' ? ('x' as const) : undefined, key: headKey(n, kit) };
        }
        const r = ranges[display.def.id];
        const midi = midiOf(n.pitch);
        return { pitch: toDisplay(n.pitch, display), head: undefined, key: headKey(n, kit), out: !!r && (midi < r[0] || midi > r[1]) };
      });
      heads.sort((a, b) => diatonic(a.pitch) - diatonic(b.pitch));
      note = new StaveNote({
        keys: heads.map((h) => vfKey(h.pitch, h.head)), duration: VF_DUR[e.dur], dots: e.dots, clef, autoStem: true,
      });
      heads.forEach((h, i) => {
        if (kit) return;
        if ('out' in h && h.out) note.setKeyStyle(i, { fillStyle: OUT_OF_RANGE, strokeStyle: OUT_OF_RANGE });
        const acc = accidentalFor(h.pitch, accState, display.keyFifths);
        if (acc && !st.tiedIn.includes(h.key)) note.addModifier(new Accidental(acc), i);
      });
      const stemUp = note.getStemDirection() === Stem.UP;
      for (const kp of note.getKeyProps()) {
        minLine = Math.min(minLine, kp.line - (stemUp ? 0 : 3.5));
        maxLine = Math.max(maxLine, kp.line + (stemUp ? 3.5 : 0));
      }
      if (e.arpeggio && e.notes.length > 1) note.addStroke(0, new Stroke(Stroke.Type.ARPEGGIO_DIRECTIONLESS));
      for (const a of e.articulations ?? []) {
        note.addModifier(new VFArticulation(VF_ART[a]).setPosition(stemUp ? 4 : 3), 0);
      }
    }
    if (e.dots && !e.fullBar) Dot.buildAndAttach([note], { all: true });
    if (st.hairpin || e.hairpin) marksBelow = true;
    if (st.pedal || e.pedal) pedalBelow = true;
    stepState(st, e, kit);
    if (e.technique) marksAbove = true;
    if (e.dynamic) marksBelow = true;
    if (st.tremolo && !e.rest && ['w', 'h', 'q', '8'].includes(e.dur)) {
      note.addModifier(new Tremolo(e.dur === '8' ? 2 : 3), 0);
    }
    notes.push(note);
  }
  // Tuplets first: they change how long their notes count for.
  const groups: StaveNote[][] = [];
  events.forEach((e, i) => {
    if (!e.tuplet) return;
    const last = groups[groups.length - 1];
    if (last && events[i - 1]?.tuplet?.id === e.tuplet.id) last.push(notes[i]);
    else groups.push([notes[i]]);
  });
  const tuplets = groups.map((g) => {
    const e = events[notes.indexOf(g[0])];
    const sounding = g.filter((n) => !n.isRest());
    const up = !sounding.length || sounding.every((n) => n.getStemDirection() === Stem.UP);
    if (up) maxLine = Math.max(maxLine, ...sounding.map((n) => Math.max(...n.getKeyProps().map((k) => k.line)) + 5), 7);
    else minLine = Math.min(minLine, ...sounding.map((n) => Math.min(...n.getKeyProps().map((k) => k.line)) - 5), -1);
    // VexFlow moves a tuplet's rests up to its notes; rests belong in the middle of the staff.
    const restLines = g.map((n) => (n.isRest() ? n.getKeyLine(0) : null));
    const tuplet = new Tuplet(g, {
      numNotes: e.tuplet!.n, notesOccupied: e.tuplet!.of,
      location: up ? Tuplet.LOCATION_TOP : Tuplet.LOCATION_BOTTOM,
    });
    g.forEach((n, k) => {
      if (restLines[k] !== null) n.setKeyLine(0, restLines[k]!);
    });
    return tuplet;
  });
  const [num, den] = timeSigAt(score, m);
  const voice = new Voice({ numBeats: num, beatValue: den }).setMode(VoiceMode.SOFT);
  voice.addTickables(notes);
  const beams = Beam.generateBeams(notes.filter((n) => !n.isRest()), {
    groups: Beam.getDefaultBeamGroups(`${num}/${den}`),
  });
  // A bracket only when the tuplet isn't beamed together, as engravers do.
  groups.forEach((g, i) => {
    const beam = g[0].getBeam();
    tuplets[i].setBracketed(!(beam && g.every((n) => n.getBeam() === beam)));
  });
  return { part, staff, clef, display, voice, notes, events, ticks, beams, tuplets, minLine, maxLine, marksAbove, marksBelow, pedalBelow };
}

const KEYS = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'];
const keyName = (fifths: number) => KEYS[fifths + 7];

/** Where the clef and key signature end on a staff (so time signatures can line up). */
function keyEnd(c: { clef: Clef; display: Display }): number {
  const s = new Stave(0, 0, 400);
  s.addClef(c.clef);
  if (c.display.keyFifths && !c.display.def.kit) s.addKeySignature(keyName(c.display.keyFifths));
  return s.getNoteStartX();
}

const sigText = (ts: [number, number]) => `${ts[0]}/${ts[1]}`;
const timeWidth = (ts: [number, number]) =>
  new Stave(0, 0, 400).addTimeSignature(sigText(ts)).getNoteStartX() - new Stave(0, 0, 400).getNoteStartX();

/** Width of the clef, key and time signature at the start of a system. */
function headerWidth(clefs: { clef: Clef; display: Display }[], time: [number, number] | null): number {
  const maxKey = Math.max(...clefs.map(keyEnd));
  return time ? maxKey + timeWidth(time) : maxKey;
}

/** What a bar starts with: a new time signature, key or tempo (only when it differs from the bar before). */
interface BarInfo {
  time: [number, number];
  key: number;
  newTime: boolean;
  newKey: boolean;
  tempo: number | null;
}
function barInfo(score: Score, m: number): BarInfo {
  const time = timeSigAt(score, m);
  const key = keyAt(score, m);
  const c = changeAt(score, m);
  const prevTime = m > 0 ? timeSigAt(score, m - 1) : null;
  return {
    time, key,
    newTime: !!prevTime && (prevTime[0] !== time[0] || prevTime[1] !== time[1]),
    newKey: m > 0 && key !== keyAt(score, m - 1),
    tempo: c.tempo !== undefined && m > 0 && c.tempo !== tempoAt(score, m - 1) ? c.tempo : null,
  };
}

/** A key change in the middle of a line: the new key, with naturals cancelling the old one. */
function keyChangeEnd(b: { display: Display }, prev: Display | null): number {
  const s = new Stave(0, 0, 400);
  if (prev && !b.display.def.kit && b.display.keyFifths !== prev.keyFifths) {
    s.addKeySignature(keyName(b.display.keyFifths), keyName(prev.keyFifths));
  }
  return s.getNoteStartX();
}

/** Room for a mid-line change of key and time signature. */
function changeWidth(info: BarInfo, rows: { display: Display; prev: Display | null }[]): number {
  if (!info.newKey && !info.newTime) return 0;
  const plain = new Stave(0, 0, 400).getNoteStartX();
  const keys = info.newKey ? Math.max(...rows.map((r) => keyChangeEnd(r, r.prev))) - plain : 0;
  return keys + (info.newTime ? timeWidth(info.time) : 0) + 8;
}

function addChange(st: Stave, b: { display: Display }, prev: Display | null, info: BarInfo, alignTo: number) {
  if (info.newKey && prev && !b.display.def.kit && b.display.keyFifths !== prev.keyFifths) {
    st.addKeySignature(keyName(b.display.keyFifths), keyName(prev.keyFifths));
  }
  if (info.newTime) st.addTimeSignature(sigText(info.time), 15 + Math.max(0, alignTo - keyChangeEnd(b, prev)));
}

function addHeader(st: Stave, b: { clef: Clef; display: Display }, timeSig: string | null, alignTo: number) {
  st.addClef(b.clef);
  if (b.display.keyFifths && !b.display.def.kit) st.addKeySignature(keyName(b.display.keyFifths));
  if (timeSig) st.addTimeSignature(timeSig, 15 + Math.max(0, alignTo - keyEnd(b)));
}

/** Room for instrument names, from the longest one. */
function nameRoom(labels: string[], brace: boolean): number {
  const c = document.createElement('canvas').getContext('2d')!;
  c.font = '14px ZillaSlab, Georgia, serif';
  const w = Math.max(0, ...labels.map((l) => c.measureText(l).width));
  return Math.ceil(w + 34 + (brace ? 10 : 0));
}

function shortName(name: string | undefined, short: string) {
  if (!name) return short;
  return name.length <= 10 ? name : short;
}

/**
 * Draws a score as one SVG per system (so printing breaks cleanly between
 * systems) and keeps what it drew: after an edit only the systems that
 * changed are drawn again.
 */
export type Layout = 'page' | 'scroll';

/** Bars per drawn segment in the scrolling layout (each is its own SVG, redrawn only when it changes). */
const SEGMENT = 4;

interface Metrics {
  w: number;
  /** Extra room for a change of key or time signature in the middle of a line. */
  change: number;
  above: number[];
  below: number[];
}

/** Stack the staves: each needs room for the notes and marks above and below it. */
function stackStaves(staves: { part: number; staff: number }[], above: number[], below: number[]) {
  const tops: number[] = [];
  let y = 30 + Math.max(16, above[0]);
  staves.forEach((s, i) => {
    if (i > 0) {
      const samePart = staves[i - 1].part === s.part;
      y += Math.max(samePart ? 34 : 44, below[i - 1] + above[i] + 14);
    }
    tops.push(y);
    y += 40;
  });
  return { tops, height: y + Math.max(30, below[below.length - 1] + 16) };
}

/** Where a glyph's ink actually is, either side of where it's drawn from (measured from the font). */
const inkCache = new Map<string, [number, number]>();
let inkCtx: CanvasRenderingContext2D | null = null;
function glyphInk(char: string, size: string): [number, number] | null {
  const font = `${size} Bravura`;
  if (!document.fonts.check(font)) return null;
  const key = `${char}|${size}`;
  let ink = inkCache.get(key);
  if (!ink) {
    inkCtx ??= document.createElement('canvas').getContext('2d');
    if (!inkCtx) return null;
    // Measured large and scaled down: at small sizes the browser rounds glyph bounds out to whole pixels.
    const BIG = 1000;
    inkCtx.font = `${BIG}px Bravura`;
    const m = inkCtx.measureText(char);
    const px = size.endsWith('pt') ? (parseFloat(size) * 4) / 3 : parseFloat(size);
    ink = [(-m.actualBoundingBoxLeft * px) / BIG, (m.actualBoundingBoxRight * px) / BIG];
    inkCache.set(key, ink);
  }
  return ink;
}

/**
 * Engrave stems the way printed music does: a stem's outer edge lines up
 * with the very edge of its notehead (VexFlow centres it on a point that
 * isn't quite the head's edge, so a corner of it showed), its flag moves
 * with it, and each beam runs exactly to the outer edges of the stems it joins.
 */
function tidyStems(svg: SVGSVGElement) {
  const nums = (d: string) => (d.match(/-?\d*\.?\d+(?:e-?\d+)?/gi) ?? []).map(Number);
  const moveStem = (g: Element, note: Element | null): { from: number; to: number; half: number } | null => {
    const path = g.querySelector('path');
    const d = path ? nums(path.getAttribute('d') ?? '') : [];
    if (!path || d.length !== 4) return null;
    const [x, base, , tip] = d;
    const half = (parseFloat(path.getAttribute('stroke-width') ?? '') || 1.5) / 2;
    const up = tip < base; // up: the stem is on the head's right side
    // The heads on the stem's side (a chord's second can sit on the other side).
    let edge: number | null = null;
    let space = 10;
    for (const t of note?.querySelectorAll('.vf-notehead text') ?? []) {
      space = (parseFloat(t.getAttribute('font-size') ?? '30') * 4) / 3 / 4; // pt to px, a quarter of the em
      const ink = glyphInk(t.textContent ?? '', t.getAttribute('font-size') ?? '30pt');
      if (!ink) {
        edge = null;
        break;
      }
      const left = Number(t.getAttribute('x')) + ink[0];
      const right = Number(t.getAttribute('x')) + ink[1];
      if (up ? left < x : right > x) edge = up ? Math.max(edge ?? -Infinity, right) : Math.min(edge ?? Infinity, left);
    }
    // Without the font's measurements, fall back to tucking the stem in by half its width.
    const to = edge === null ? x + (up ? -half : half) : up ? edge - half : edge + half;
    // Start where the font says a stem joins the head (a little off its middle,
    // where the head is widest), not at its middle, where its curve has turned away.
    const from = edge === null ? base : base + (up ? -1 : 1) * 0.168 * space;
    path.setAttribute('d', `M${to} ${from}L${to} ${tip}`);
    return { from: x, to, half };
  };
  // Stems drawn with their notes (and their flags).
  for (const note of svg.querySelectorAll('g.vf-stavenote')) {
    const stem = note.querySelector(':scope > g.vf-stem');
    const moved = stem && moveStem(stem, note);
    if (!moved) continue;
    for (const flag of note.querySelectorAll(':scope > text, :scope > g.vf-flag')) flag.setAttribute('transform', `translate(${moved.to - moved.from} 0)`);
  }
  // Stems drawn by their beams, and the beams themselves.
  for (const beam of svg.querySelectorAll('g.vf-beam')) {
    const stems = [...beam.querySelectorAll(':scope > g.vf-stem')]
      .map((g) => moveStem(g, svg.querySelector(`[id="${g.getAttribute('data-note')}"]`)))
      .filter((m) => m !== null);
    if (!stems.length) continue;
    const nearest = (x: number) => stems.reduce((a, b) => (Math.abs(b.from - x) < Math.abs(a.from - x) ? b : a));
    for (const strip of beam.querySelectorAll(':scope > path')) {
      const d = nums(strip.getAttribute('d') ?? '');
      if (d.length !== 8) continue;
      let [x1, y1, , y1b, x2, y2b, , y2] = d;
      const slope = x2 !== x1 ? (y2 - y1) / (x2 - x1) : 0;
      const a = nearest(x1);
      const b = nearest(x2);
      // Only ends that sit on a stem: a short partial beam's free end stays put.
      const nx1 = Math.abs(a.from - x1) <= a.half * 2 + 0.01 ? a.to - a.half : x1;
      const nx2 = Math.abs(b.from - x2) <= b.half * 2 + 0.01 ? b.to + b.half : x2;
      y1 += slope * (nx1 - x1);
      y1b += slope * (nx1 - x1);
      y2 += slope * (nx2 - x2);
      y2b += slope * (nx2 - x2);
      x1 = nx1;
      x2 = nx2;
      strip.setAttribute('d', `M${x1} ${y1}L${x1} ${y1b}L${x2} ${y2b}L${x2} ${y2}Z`);
    }
  }
}

/**
 * Move the staff and ledger lines into their own drawing underneath the music.
 * In one SVG, browsers sometimes repaint the font-drawn noteheads below the
 * lines on high-density screens; separate layers can't swap round.
 */
function layerLines(div: HTMLDivElement, svg: SVGSVGElement) {
  const under = svg.cloneNode(false) as SVGSVGElement;
  under.classList.add('lines-layer');
  under.setAttribute('aria-hidden', 'true');
  for (const g of svg.querySelectorAll(':scope > g.vf-stave')) under.append(g);
  for (const line of svg.querySelectorAll('g.vf-stavenote > path')) {
    // A ledger line: remember its note, so it's coloured with it when selected.
    line.setAttribute('data-note', line.parentElement!.id);
    under.append(line);
  }
  div.insertBefore(under, svg);
}

function newSvg(div: HTMLDivElement, width: number, height: number) {
  const renderer = new Renderer(div, Renderer.Backends.SVG);
  renderer.resize(width, height);
  const ctx = renderer.getContext();
  ctx.setFillStyle(INK);
  ctx.setStrokeStyle(INK);
  const svg = div.querySelector('svg')!;
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.removeAttribute('pointer-events');
  // Let the page size it: the viewBox keeps proportions, so it fits screen and paper alike.
  div.style.removeProperty('width');
  div.style.removeProperty('height');
  svg.style.removeProperty('width');
  svg.style.removeProperty('height');
  return { ctx, svg };
}

export class ScoreView {
  private metrics = new Map<string, Metrics>();
  private cache = new Map<string, SystemInfo>();
  /** Forget what's drawn, so the next render draws everything afresh (once the music font has loaded). */
  invalidate() {
    this.cache.clear();
    this.panelKey = '';
  }
  private panelKey = '';
  /** Instrument ranges, for marking notes that can't be played. */
  ranges: Ranges = {};
  systems: SystemInfo[] = [];
  /** Width of the pinned names-and-clefs panel in the scrolling layout. */
  panelWidth = 0;
  /** The bar at the left edge of the view (the pinned panel shows its key). */
  private panelBar = 0;
  private drawPanel: ((m: number) => void) | null = null;
  private overlay: HTMLDivElement | null = null;

  /** In the scrolling layout: keep the pinned key signature in step with the music at the left edge. */
  scrolledTo(scrollLeft: number) {
    if (!this.drawPanel) return;
    let bar = 0;
    for (const sys of this.systems) {
      const left = sys.div.offsetLeft;
      const scale = sys.div.offsetWidth / sys.width;
      for (const [m, col] of sys.timeline) if (left + col.x0 * scale <= scrollLeft + 4) bar = m;
    }
    if (bar === this.panelBar) return;
    this.panelBar = bar;
    this.drawPanel(bar);
  }

  /** `panel` holds the pinned instrument names, clefs and keys in the scrolling layout. */
  constructor(private host: HTMLElement, private panel?: HTMLElement) {}

  render(score: Score, width: number, concert: boolean, layout: Layout = 'page'): SystemInfo[] {
    width = Math.max(640, width);
    const staves: { part: number; staff: number }[] = [];
    score.parts.forEach((p, pi) => p.staves.forEach((_, si) => staves.push({ part: pi, staff: si })));
    if (!staves.length) {
      this.host.replaceChildren();
      this.panel?.replaceChildren();
      this.panelKey = '';
      this.cache.clear();
      return (this.systems = []);
    }

    // What every measure looks like, and what it inherits from the one before.
    const global = JSON.stringify([
      concert, score.measures, score.parts.map((p) => [p.instrument, p.name, this.ranges[p.instrument]]),
    ]);
    const states: StaffState[][] = [];
    const carry = staves.map(freshState);
    const colKeys: string[] = [];
    const bars: BarInfo[] = Array.from({ length: score.measures }, (_, m) => barInfo(score, m));
    for (let m = 0; m < score.measures; m++) {
      states.push(carry.map(copyState));
      const evs = staves.map((s) => score.parts[s.part].staves[s.staff][m]);
      // A bar ends in a double barline when the key changes after it.
      colKeys.push(JSON.stringify([evs, states[m], bars[m], !!bars[m + 1]?.newKey], (k, v) => (k === 'id' ? undefined : v)));
      staves.forEach((s, i) => {
        const kit = !!displayFor(score, s.part, true).def.kit;
        for (const e of evs[i]) stepState(carry[i], e, kit);
      });
    }

    // 1. How much room each measure needs (cached by content).
    const built = new Map<number, BuiltMeasure>();
    const build = (m: number) => {
      let b = built.get(m);
      if (!b) {
        b = this.buildColumn(score, staves, m, concert, states[m]);
        built.set(m, b);
      }
      return b;
    };
    const metric = (m: number): Metrics => {
      const k = global + colKeys[m];
      let mt = this.metrics.get(k);
      if (!mt) {
        const b = build(m);
        const rows = b.staffs.map((st) => ({ display: st.display, prev: m > 0 ? displayFor(score, st.part, concert, m - 1) : null }));
        mt = {
          w: b.minWidth,
          change: changeWidth(bars[m], rows),
          above: b.staffs.map((st, i) => Math.max(0, st.maxLine - 5) * 10 + (st.marksAbove ? 22 : 0) + (i === 0 && bars[m].tempo ? 24 : 0)),
          below: b.staffs.map((st) => Math.max(0, 1 - st.minLine) * 10 + (st.marksBelow ? 30 : 0) + (st.pedalBelow ? PEDAL_ROOM : 0)),
        };
        this.metrics.set(k, mt);
      }
      return mt;
    };
    const minWidth = (m: number) => metric(m).w;
    if (this.metrics.size > 20000) this.metrics.clear();

    // 2. Break into systems.
    const clefInfoAt = (m: number) => staves.map((s) => {
      const display = displayFor(score, s.part, concert, m);
      return { clef: display.def.clefs[s.staff] as Clef, display };
    });
    /** Clef, key (and time signature, at the start or where it changes) for a system starting at bar m. */
    const headAt = (m: number) => headerWidth(clefInfoAt(m), m === 0 || bars[m].newTime ? bars[m].time : null);
    const anyBrace = score.parts.some((_, i) => displayFor(score, i, true).def.brace);
    const nameFirst = Math.max(90, nameRoom(score.parts.map((p, i) => p.name ?? displayFor(score, i, true).def.name), anyBrace));
    const nameRest = Math.max(56, nameRoom(score.parts.map((p, i) => shortName(p.name, displayFor(score, i, true).def.short)), anyBrace));
    const right = 16;
    if (layout === 'scroll') {
      // The pinned panel is wide enough for every key the piece passes through.
      const keyBars = bars.map((b, m) => (m === 0 || b.newKey ? m : -1)).filter((m) => m >= 0);
      const headRest = Math.max(...keyBars.map((m) => headerWidth(clefInfoAt(m), null)));
      return this.renderStrip(score, staves, { global, colKeys, states, bars, concert, clefInfoAt, keyBars, nameFirst, headRest }, build, metric);
    }
    this.panel?.replaceChildren();
    this.panelKey = '';
    this.panelWidth = 0;
    this.drawPanel = null;
    const breaks: number[][] = [];
    let cur: number[] = [];
    let used = 0;
    for (let m = 0; m < score.measures; m++) {
      const avail = width - (breaks.length === 0 ? nameFirst : nameRest) - right;
      const head = cur.length === 0 ? headAt(m) : metric(m).change;
      const need = minWidth(m) + head;
      if (cur.length && used + need > avail) {
        breaks.push(cur);
        cur = [];
        used = 0;
        m--;
        continue;
      }
      cur.push(m);
      used += need;
    }
    if (cur.length) breaks.push(cur);

    // 3. Draw the systems that changed; keep the rest.
    const next = new Map<string, SystemInfo>();
    const out: SystemInfo[] = [];
    breaks.forEach((ms, sysIndex) => {
      const isLast = sysIndex === breaks.length - 1;
      const key = JSON.stringify(['page', global, width, sysIndex === 0, isLast, nameFirst, nameRest, ms, ms.map((m) => colKeys[m])]);
      let info = this.cache.get(key);
      if (!info) {
        info = this.drawSystem(score, staves, ms, {
          width, left: sysIndex === 0 ? nameFirst : nameRest, right, first: sysIndex === 0, isLast,
          head: headAt(ms[0]), concert, clefInfo: clefInfoAt(ms[0]), scroll: false, bars,
        }, build, metric, states[ms[0]]);
      }
      next.set(key, info);
      out.push(info);
    });
    return this.finish(next, out);
  }

  private finish(next: Map<string, SystemInfo>, out: SystemInfo[]) {
    this.cache = next;
    const divs = out.map((s) => s.div);
    const shown = [...this.host.children].filter((c) => c !== this.overlay);
    if (divs.length !== shown.length || divs.some((d, i) => shown[i] !== d)) {
      this.host.replaceChildren(...divs);
    }
    this.overlay?.remove();
    this.overlay = null;
    return (this.systems = out);
  }

  /** Slurs and hairpins that cross from one segment of the scrolling layout into another, drawn whole. */
  private drawJoins(staves: { part: number; staff: number }[], out: SystemInfo[]) {
    const offsets: number[] = [];
    let total = 0;
    for (const s of out) {
      offsets.push(total);
      total += s.width;
    }
    const crossing = staves.map((_, i) => {
      const line: (Ext & { seg: number })[] = out.flatMap((s, si) => s.lines[i].map((p) => ({ ...p, x: p.x + offsets[si], seg: si })));
      // Pedals are all drawn here, so a change of pedal at the start of a segment still shows as a notch.
      return { line, spans: spanList(line).filter(([a, b, kind]) => kind === 'pedal' || line[a].seg !== line[b].seg) };
    });
    if (!out.length || !crossing.some((c) => c.spans.length)) return;
    const div = document.createElement('div');
    div.className = 'span-overlay';
    const { ctx } = newSvg(div, total, out[0].height);
    div.style.width = `${total}px`;
    ctx.setFillStyle(INK);
    ctx.setStrokeStyle(INK);
    crossing.forEach(({ line, spans }, i) => {
      for (const [a, b, kind] of spans) {
        if (kind === 'slur') drawSlur(ctx, line, a, b, 0, total);
        else if (kind === 'pedal') drawPedal(ctx, line, a, b, out[0].bottoms[i], 0, total);
        else drawHairpin(ctx, line, a, b, kind, out[0].bottoms[i], 0, total);
      }
    });
    this.overlay = div;
    this.host.appendChild(div);
  }

  /**
   * The scrolling layout: the whole piece on one line, drawn in segments of a
   * few bars that share the same staff positions, with names, clefs and key
   * signatures pinned at the left.
   */
  private renderStrip(
    score: Score,
    staves: { part: number; staff: number }[],
    g: {
      global: string; colKeys: string[]; states: StaffState[][]; bars: BarInfo[]; concert: boolean;
      clefInfoAt: (m: number) => { clef: Clef; display: Display }[]; keyBars: number[]; nameFirst: number; headRest: number;
    },
    build: (m: number) => BuiltMeasure,
    metric: (m: number) => Metrics,
  ): SystemInfo[] {
    const above = staves.map((_, i) => Math.max(0, ...Array.from({ length: score.measures }, (_, m) => metric(m).above[i])));
    const below = staves.map((_, i) => Math.max(0, ...Array.from({ length: score.measures }, (_, m) => metric(m).below[i])));
    const fixed = stackStaves(staves, above, below);
    const stretch = 1.2;

    // The pinned panel, showing the key in force at the left edge of the view.
    this.panelWidth = Math.ceil(g.nameFirst + g.headRest + 8);
    this.drawPanel = (m: number) => {
      const from = [...g.keyBars].reverse().find((k) => k <= m) ?? 0;
      const clefInfo = g.clefInfoAt(from);
      const panelKey = JSON.stringify([g.global, fixed, this.panelWidth, clefInfo.map((c) => c.display.keyFifths)]);
      if (!this.panel || panelKey === this.panelKey) return;
      this.panelKey = panelKey;
      const div = document.createElement('div');
      div.className = 'panel-svg';
      const { ctx } = newSvg(div, this.panelWidth, fixed.height);
      const alignTo = Math.max(...clefInfo.map(keyEnd));
      const row = clefInfo.map((c, i) => {
        // One pixel longer than the panel, so its staff lines overlap the music's with no seam.
        const st = new Stave(g.nameFirst, fixed.tops[i] - 40, this.panelWidth - g.nameFirst + 1);
        addHeader(st, c, null, alignTo);
        st.setEndBarType(BarlineType.NONE);
        st.setContext(ctx).draw();
        return st;
      });
      connectGroups(score, staves, row, ctx, true, false);
      drawNames(ctx, score, staves, fixed.tops, g.nameFirst, true, g.concert);
      this.panel.replaceChildren(div);
      this.panel.style.width = `${this.panelWidth}px`;
    };
    this.drawPanel(this.panelBar);

    // The segments.
    const timeOnly = timeWidth(g.bars[0].time);
    const next = new Map<string, SystemInfo>();
    const out: SystemInfo[] = [];
    for (let start = 0; start < score.measures; start += SEGMENT) {
      const ms = Array.from({ length: Math.min(SEGMENT, score.measures - start) }, (_, i) => start + i);
      const isLast = ms[ms.length - 1] === score.measures - 1;
      const head = start === 0 ? timeOnly : 0;
      const right = isLast ? 2 : 0;
      const width = Math.ceil(ms.reduce((a, m) => a + metric(m).w * stretch + metric(m).change, 0) + head + right);
      const key = JSON.stringify(['scroll', g.global, fixed, ms, isLast, ms.map((m) => g.colKeys[m])]);
      let info = this.cache.get(key);
      if (!info) {
        info = this.drawSystem(score, staves, ms, {
          width, left: 0, right, first: start === 0, isLast, head, concert: g.concert, clefInfo: g.clefInfoAt(ms[0]),
          scroll: true, stretch, fixed, bars: g.bars,
        }, build, metric, g.states[ms[0]]);
        info.div.style.width = `${width}px`;
      }
      next.set(key, info);
      out.push(info);
    }
    this.finish(next, out);
    this.drawJoins(staves, out);
    return (this.systems = out);
  }

  private buildColumn(score: Score, staves: { part: number; staff: number }[], m: number, concert: boolean, states: StaffState[]): BuiltMeasure {
    const bs = staves.map((s, i) => buildStaff(score, s.part, s.staff, m, concert, states[i], this.ranges));
    const formatter = new Formatter();
    for (const b of bs) formatter.joinVoices([b.voice]);
    const min = formatter.preCalculateMinTotalWidth(bs.map((b) => b.voice));
    return { staffs: bs, formatter, minWidth: Math.max(min * 1.35 + 24, 90) };
  }

  private drawSystem(
    score: Score,
    staves: { part: number; staff: number }[],
    ms: number[],
    o: {
      width: number; left: number; right: number; first: boolean; isLast: boolean; head: number; concert: boolean;
      clefInfo: { clef: Clef; display: Display }[];
      /** A segment of the scrolling layout: no names or clefs, bar numbers on every bar. */
      scroll: boolean;
      stretch?: number;
      fixed?: { tops: number[]; height: number };
      bars: BarInfo[];
    },
    build: (m: number) => BuiltMeasure,
    metric: (m: number) => Metrics,
    incoming: StaffState[],
  ): SystemInfo {
    const { width, left, right } = o;
    const minWidth = (m: number) => metric(m).w;
    // Mid-line changes of key or time take fixed room; the music stretches into the rest.
    const extra = (m: number, col: number) => (col === 0 && !o.scroll ? 0 : metric(m).change);
    const avail = width - left - right - ms.reduce((a, m, col) => a + extra(m, col), 0);
    const natural = ms.reduce((a, m) => a + minWidth(m), 0);
    const stretch = o.stretch ?? (o.isLast && natural + o.head < avail * 0.7 ? 1.15 : (avail - o.head) / natural);
    const cols = ms.map((m) => build(m));

    // Vertical room: each staff needs space for notes and marks above and below it.
    const { tops, height } = o.fixed ?? stackStaves(
      staves,
      staves.map((_, i) => Math.max(...cols.map((c, col) => {
        const b = c.staffs[i];
        return Math.max(0, b.maxLine - 5) * 10 + (b.marksAbove ? 22 : 0) + (i === 0 && o.bars[ms[col]].tempo ? 24 : 0);
      }))),
      staves.map((_, i) => Math.max(...cols.map((c) => {
        const b = c.staffs[i];
        return Math.max(0, 1 - b.minLine) * 10 + (b.marksBelow ? 30 : 0) + (b.pedalBelow ? PEDAL_ROOM : 0);
      }))),
    );

    const div = document.createElement('div');
    div.className = 'system';
    const { ctx, svg } = newSvg(div, width, height);

    const info: SystemInfo = {
      div, svg, width, height, firstMeasure: ms[0], lastMeasure: ms[ms.length - 1], staffs: [], timeline: new Map(),
      top: tops[0], bottom: tops[tops.length - 1] + 40, lines: [], bottoms: [],
    };
    const firstStaves: Stave[] = [];
    const ties: { from: StaveNote; event: Event; staff: number }[] = [];
    const noteOf = new Map<Event, StaveNote>();
    const marks: (() => void)[] = [];
    const alignTo = Math.max(...o.clefInfo.map(keyEnd));
    /** Each staff's notes in this system, in order, for slurs and hairpins. */
    const lines: Line = staves.map(() => []);
    const bottoms: number[] = [];
    let musicLeft = Infinity;
    const tempos: [number, number][] = [];

    let x = left;
    const barStarts: [number, number][] = [];
    ms.forEach((m, col) => {
      const bm = cols[col];
      barStarts.push([m, x]);
      const bar = o.bars[m];
      const w = minWidth(m) * stretch + (col === 0 ? o.head : 0) + extra(m, col);
      const prevDisplays = bm.staffs.map((b) => (m > 0 ? displayFor(score, b.part, o.concert, m - 1) : null));
      const changeAlign = Math.max(...bm.staffs.map((b, i) => keyChangeEnd(b, prevDisplays[i])));
      const row = bm.staffs.map((b, i) => {
        const st = new Stave(x, tops[i] - 40, w);
        if (o.scroll && m === 0) {
          st.addTimeSignature(sigText(bar.time));
          st.setBegBarType(BarlineType.NONE);
        } else if (!o.scroll && col === 0) {
          addHeader(st, b, m === 0 || bar.newTime ? sigText(bar.time) : null, alignTo);
        } else addChange(st, b, prevDisplays[i], bar, changeAlign);
        if (m === score.measures - 1) st.setEndBarType(BarlineType.END);
        else if (o.bars[m + 1]?.newKey) st.setEndBarType(BarlineType.DOUBLE);
        return st;
      });
      if (bar.tempo) tempos.push([x, bar.tempo]);
      const startX = Math.max(...row.map((s) => s.getNoteStartX()));
      for (const s of row) s.setNoteStartX(startX);
      musicLeft = Math.min(musicLeft, startX);
      const usable = row[0].getNoteEndX() - startX - 14;
      bm.formatter.format(bm.staffs.map((b) => b.voice), Math.max(40, usable));

      const points: [number, number][] = [];
      bm.staffs.forEach((b, i) => {
        const st = row[i];
        st.setContext(ctx).draw();
        if (col === 0) firstStaves[i] = st;
        b.voice.draw(ctx, st);
        for (const beam of b.beams) beam.setContext(ctx).draw();
        for (const t of b.tuplets) t.setContext(ctx).draw();

        const topLineY = st.getYForLine(0);
        const bottomLineY = st.getYForLine(4);
        bottoms[i] = bottomLineY;
        const hit: StaffHit = {
          part: b.part, staff: b.staff, measure: m, x0: x, x1: x + w, topLineY,
          spacing: st.getSpacingBetweenLines(), clef: b.clef, display: b.display, events: [],
        };
        b.events.forEach((e, ei) => {
          const n = b.notes[ei];
          const nx = n.getAbsoluteX();
          // Systems are drawn before they're on the page, so find the note inside this one's SVG.
          const el = svg.querySelector<SVGElement>(`[id="vf-${n.getAttribute('id')}"]`) ?? undefined;
          hit.events.push({ tick: b.ticks[ei], x: nx, el });
          // A beamed note's stem is drawn by its beam: tie it to the note, so it's coloured with it.
          const stem = n.getBeam() ? n.getStem() : undefined;
          if (el && stem) svg.querySelector(`[id="vf-${stem.getAttribute('id')}"]`)?.setAttribute('data-note', el.id);
          points.push([b.ticks[ei], e.fullBar ? startX : nx]);
          noteOf.set(e, n);
          const bb = n.getBoundingBox();
          lines[i].push({
            e, x: nx, top: bb.getY(), bottom: bb.getY() + bb.getH(), width: n.getGlyphWidth?.() ?? 11,
            up: n.getStemDirection() === Stem.UP,
          });
          if (!e.rest && e.notes.some((h) => h.tie)) ties.push({ from: n, event: e, staff: i });
          // Dynamics under the staff, playing techniques over it.
          if (e.dynamic || e.technique) {
            const bb = n.getBoundingBox();
            const mx = e.fullBar ? startX + 4 : nx - 2;
            marks.push(() => {
              if (e.dynamic) {
                ctx.setFont('Bravura', '24px');
                ctx.fillText(dynamicGlyphs(e.dynamic), mx, Math.max(bottomLineY + 26, bb.getY() + bb.getH() + 20));
              }
              if (e.technique) {
                ctx.setFont('ZillaSlab', '14px', 'normal', 'italic');
                ctx.fillText(e.technique, mx, Math.min(topLineY - 12, bb.getY() - 10));
              }
            });
          }
        });
        info.staffs.push(hit);
      });
      points.sort((a, b) => a[0] - b[0]);
      info.timeline.set(m, { x0: startX - 6, x1: x + w, points });
      connectGroups(score, staves, row, ctx, false);
      x += w;
    });

    ctx.save();
    ctx.setFillStyle(INK);
    for (const draw of marks) draw();
    ctx.restore();

    // Slurs and hairpins, including the parts of ones that run in from the last system or on to the next.
    const musicRight = x - 4;
    ctx.save();
    ctx.setFillStyle(INK);
    ctx.setStrokeStyle(INK);
    // In the scrolling layout the line goes on unbroken, so ones crossing into another segment are drawn
    // whole over the top (see drawJoins); on the page, they break at the end of the line, as engraved.
    staves.forEach((_, i) => {
      drawSpans(ctx, lines[i], bottoms[i], o.scroll ? null : incoming[i], musicLeft, musicRight, !o.scroll);
    });
    ctx.restore();
    info.lines = lines;
    info.bottoms = bottoms;

    // Tempo changes, over the top staff.
    if (tempos.length) {
      ctx.save();
      for (const [tx, bpm] of tempos) {
        const y = tops[0] - 38; // above the bar numbers
        ctx.setFont('Bravura', '20px');
        ctx.fillText('\uECA5', tx + 6, y);
        ctx.setFont('ZillaSlab', '14px', 'bold');
        ctx.fillText(`= ${bpm}`, tx + 18, y);
      }
      ctx.restore();
    }

    // Ties: to the next event on the same staff if it's in this system, otherwise running off the edge.
    for (const t of ties) {
      const s = staves[t.staff];
      const kit = !!displayFor(score, s.part, true).def.kit;
      const next = findNext(score.parts[s.part].staves[s.staff], t.event);
      const toNote = next ? noteOf.get(next) : undefined;
      const sortedFrom = sortHeads(t.event);
      const sortedTo = next && !next.rest ? sortHeads(next) : [];
      const idx: number[] = [];
      const lastIdx: number[] = [];
      sortedFrom.forEach((h, i) => {
        if (!h.tie) return;
        const j = sortedTo.findIndex((n) => headKey(n, kit) === headKey(h, kit));
        if (toNote && j < 0) return; // nothing to tie to
        idx.push(i);
        lastIdx.push(j >= 0 ? j : i);
      });
      if (!idx.length) continue;
      new StaveTie({ firstNote: t.from, lastNote: toNote ?? null, firstIndexes: idx, lastIndexes: lastIdx })
        .setContext(ctx).draw();
    }

    // Ties coming in from the previous system.
    staves.forEach((s, i) => {
      if (!incoming[i].tiedIn.length) return;
      const kit = !!displayFor(score, s.part, true).def.kit;
      const first = score.parts[s.part].staves[s.staff][ms[0]][0];
      const toNote = first && noteOf.get(first);
      if (!first || first.rest || !toNote) return;
      const idx = sortHeads(first).map((h, j) => (incoming[i].tiedIn.includes(headKey(h, kit)) ? j : -1)).filter((j) => j >= 0);
      if (idx.length) new StaveTie({ firstNote: null, lastNote: toNote, firstIndexes: idx, lastIndexes: idx }).setContext(ctx).draw();
    });

    ctx.save();
    if (o.scroll) {
      // Bar numbers on every bar, since there are no system starts to count from.
      ctx.setFont('ZillaSlab', '12px', 'normal', 'italic');
      for (const [m, bx] of barStarts) if (m > 0) ctx.fillText(String(m + 1), bx + 3, tops[0] - 22);
    } else {
      // System start: line, brackets and braces, names, bar number.
      connectGroups(score, staves, firstStaves, ctx, true);
      drawNames(ctx, score, staves, tops, left, o.first, o.concert);
      if (ms[0] > 0) {
        ctx.setFont('ZillaSlab', '12px', 'normal', 'italic');
        ctx.fillText(String(ms[0] + 1), left + 2, tops[0] - 22);
      }
    }
    ctx.restore();
    tidyStems(svg);
    layerLines(div, svg);
    return info;
  }

  /** Mark the selected note (or every note in a range: from, to end exclusive), and show the input cursor. */
  highlight(selection: Loc | null, cursor: Loc | null, range: HighlightRange | null = null, head: number | null = null) {
    this.host.querySelectorAll('.sel').forEach((el) => el.classList.remove('sel'));
    this.host.querySelectorAll('.input-cursor, .range-box').forEach((el) => el.remove());
    const mark = (sys: SystemInfo, el?: SVGElement) => {
      if (!el) return;
      el.classList.add('sel');
      if (el.id) sys.div.querySelectorAll(`[data-note="${el.id}"]`).forEach((l) => l.classList.add('sel'));
    };
    if (range) {
      // Every note and rest in the range is marked, just as one selected note is, on a soft box.
      const before = (m: number, t: number, [bm, bt]: [number, number]) => m < bm || (m === bm && t < bt);
      const inStaff = new Set(range.staves.map(([p, st]) => `${p}:${st}`));
      for (const sys of this.systems) {
        let left = Infinity;
        let right = -Infinity;
        let top = Infinity;
        let bottom = -Infinity;
        for (const h of sys.staffs) {
          if (!inStaff.has(`${h.part}:${h.staff}`)) continue;
          const chosen = h.events.filter((e) => !before(h.measure, e.tick, range.from) && before(h.measure, e.tick, range.to));
          if (!chosen.length) continue;
          for (const e of chosen) mark(sys, e.el);
          const after = h.events.find((e) => !before(h.measure, e.tick, range.to));
          left = Math.min(left, chosen[0].x - 12);
          right = Math.max(right, after ? after.x - 12 : h.x1 - 3);
          top = Math.min(top, h.topLineY - 12);
          bottom = Math.max(bottom, h.topLineY + h.spacing * 4 + 12);
        }
        if (left === Infinity) continue;
        const box = document.createElement('div');
        box.className = 'range-box';
        box.style.left = `${(left / sys.width) * 100}%`;
        box.style.width = `${((right - left) / sys.width) * 100}%`;
        box.style.top = `${(top / sys.height) * 100}%`;
        box.style.height = `${((bottom - top) / sys.height) * 100}%`;
        // Behind the music, like the paper: it tints, and never covers a note.
        sys.div.insertBefore(box, sys.div.firstChild);
      }
    }
    const find = (l: Loc) => {
      for (const sys of this.systems) {
        if (l.measure < sys.firstMeasure || l.measure > sys.lastMeasure) continue;
        const hit = sys.staffs.find((h) => h.part === l.part && h.staff === l.staff && h.measure === l.measure);
        if (hit) return { sys, hit };
      }
      return null;
    };
    if (selection) {
      const f = find(selection);
      const el = f?.hit.events.find((e) => e.tick === selection.tick)?.el;
      // One note of a chord on its own (head: from the bottom up): just its notehead.
      const heads = el && head !== null ? el.querySelectorAll<SVGElement>('.vf-notehead') : null;
      if (heads?.[head!]) heads[head!].classList.add('sel');
      else if (f) mark(f.sys, el);
    }
    if (cursor) {
      const f = find(cursor);
      if (f) {
        const { sys, hit } = f;
        const at = hit.events.find((e) => e.tick === cursor.tick) ?? hit.events.find((e) => e.tick > cursor.tick);
        const cx = at ? at.x - 5 : hit.x1 - 20;
        const box = document.createElement('div');
        box.className = 'input-cursor';
        box.style.left = `${(cx / sys.width) * 100}%`;
        box.style.top = `${((hit.topLineY - 14) / sys.height) * 100}%`;
        box.style.width = `${(22 / sys.width) * 100}%`;
        box.style.height = `${((hit.spacing * 4 + 28) / sys.height) * 100}%`;
        sys.div.appendChild(box);
      }
    }
  }
}

type Ctx = ReturnType<Renderer['getContext']>;

/** Instrument names, right-aligned against the start of the staves. */
function drawNames(ctx: Ctx, score: Score, staves: { part: number; staff: number }[], tops: number[], left: number, full: boolean, concert: boolean) {
  ctx.save();
  ctx.setFont('ZillaSlab', '14px');
  staves.forEach((s, i) => {
    if (s.staff !== 0) return;
    const part = score.parts[s.part];
    const def = displayFor(score, s.part, concert).def;
    const label = full ? part.name ?? def.name : shortName(part.name, def.short);
    const count = part.staves.length;
    const mid = (tops[i] + tops[i + count - 1] + 40) / 2 + 5;
    const tw = ctx.measureText(label).width;
    ctx.fillText(label, left - 22 - tw - (def.brace ? 8 : 0), mid);
  });
  ctx.restore();
}

function sortHeads(e: Event) {
  return [...e.notes].sort((a, b) => diatonic(a.pitch) - diatonic(b.pitch));
}

function findNext(measures: Event[][], e: Event): Event | null {
  for (let m = 0; m < measures.length; m++) {
    const i = measures[m].indexOf(e);
    if (i < 0) continue;
    if (i + 1 < measures[m].length) return measures[m][i + 1];
    return measures[m + 1]?.[0] ?? null;
  }
  return null;
}

const BRACKETED = new Set(['woodwinds', 'brass', 'strings', 'voices']);
const familyOf = (score: Score, part: number) => displayFor(score, part, true).def.family;

/** Brackets for each section, braces for keyboards, and barlines that run through each section. */
function connectGroups(
  score: Score, staves: { part: number; staff: number }[], row: Stave[], ctx: Ctx, start: boolean, ends = true,
) {
  if (!row.length) return;
  if (start) new StaveConnector(row[0], row[row.length - 1]).setType('singleLeft').setContext(ctx).draw();
  let i = 0;
  while (i < staves.length) {
    const fam = familyOf(score, staves[i].part);
    let j = i;
    while (j + 1 < staves.length && familyOf(score, staves[j + 1].part) === fam) j++;
    if (j > i && BRACKETED.has(fam)) {
      if (start) new StaveConnector(row[i], row[j]).setType('bracket').setContext(ctx).draw();
      if (ends) new StaveConnector(row[i], row[j]).setType('singleRight').setContext(ctx).draw();
    }
    i = j + 1;
  }
  staves.forEach((s, k) => {
    if (s.staff !== 0) return;
    const part = score.parts[s.part];
    if (part.staves.length < 2) return;
    const last = k + part.staves.length - 1;
    const def = displayFor(score, s.part, true).def;
    if (start && def.brace) new StaveConnector(row[k], row[last]).setType('brace').setContext(ctx).draw();
    if (ends) new StaveConnector(row[k], row[last]).setType('singleRight').setContext(ctx).draw();
  });
}

/** Which staff position (as a displayed pitch) a y coordinate falls on. */
export function pitchAtY(hit: StaffHit, y: number): Pitch {
  const top = diatonic(TOP_LINE[hit.clef]);
  const d = top + Math.round((hit.topLineY - y) / (hit.spacing / 2));
  const step = (['C', 'D', 'E', 'F', 'G', 'A', 'B'] as const)[((d % 7) + 7) % 7];
  return { step, octave: Math.floor(d / 7), alter: 0 };
}

/** Find what's under a point: the staff-measure, and the event at that spot. */
export function hitTest(sys: SystemInfo, x: number, y: number) {
  let best: StaffHit | null = null;
  let bestDist = Infinity;
  for (const h of sys.staffs) {
    if (x < h.x0 || x > h.x1) continue;
    const top = h.topLineY - 30;
    const bottom = h.topLineY + h.spacing * 4 + 30;
    const d = y < top ? top - y : y > bottom ? y - bottom : Math.abs(y - (h.topLineY + h.spacing * 2)) / 1000;
    if (d < bestDist) {
      bestDist = d;
      best = h;
    }
  }
  if (!best || bestDist > 30) return null;
  let ev = best.events[0];
  for (const e of best.events) if (x >= e.x - 8) ev = e;
  return { hit: best, event: ev };
}

type Span = [number, number, 'slur' | 'pedal' | Hairpin];

/** Complete slurs and hairpins in a line of notes: [start, end, kind]. */
function spanList(line: Ext[]): Span[] {
  const out: Span[] = [];
  let slur = -1;
  let pin = -1;
  let ped = -1;
  line.forEach(({ e }, k) => {
    if (e.slurEnd && slur >= 0) {
      out.push([slur, k, 'slur']);
      slur = -1;
    }
    if (e.slurStart) slur = k;
    if (e.hairpinEnd && pin >= 0) {
      out.push([pin, k, line[pin].e.hairpin!]);
      pin = -1;
    }
    if (e.hairpin) pin = k;
    if (e.pedal) ped = k;
    if (e.pedalEnd && ped >= 0) {
      out.push([ped, k, 'pedal']);
      ped = -1;
    }
  });
  return out;
}

/**
 * A staff's slurs and hairpins in one system. With `incoming` (page layout),
 * ones that run in from the last line or on to the next are drawn broken at
 * the edges; without it (scrolling layout), only those that start and end here.
 */
function drawSpans(ctx: Ctx, line: Ext[], bottomLine: number, incoming: StaffState | null, left: number, right: number, pedals = true) {
  let slurFrom: number | null = incoming?.slur ? -1 : null;
  let pinFrom: number | null = incoming?.hairpin ? -1 : null;
  let pinKind: Hairpin | null = incoming?.hairpin ?? null;
  let pedFrom: number | null = incoming?.pedal ? -1 : null;
  line.forEach(({ e }, k) => {
    if (e.slurEnd && slurFrom !== null) {
      drawSlur(ctx, line, slurFrom, k, left, right);
      slurFrom = null;
    }
    if (e.slurStart) slurFrom = k;
    if (e.hairpinEnd && pinFrom !== null && pinKind) {
      drawHairpin(ctx, line, pinFrom, k, pinKind, bottomLine, left, right);
      pinFrom = null;
    }
    if (e.hairpin) {
      pinFrom = k;
      pinKind = e.hairpin;
    }
    if (e.pedal) pedFrom = k;
    if (e.pedalEnd && pedFrom !== null) {
      if (pedals) drawPedal(ctx, line, pedFrom, k, bottomLine, left, right);
      pedFrom = null;
    }
  });
  if (!incoming) return;
  if (pedFrom !== null && pedals) drawPedal(ctx, line, pedFrom, line.length, bottomLine, left, right);
  if (slurFrom !== null) drawSlur(ctx, line, slurFrom, line.length, left, right);
  if (pinFrom !== null && pinKind) drawHairpin(ctx, line, pinFrom, line.length, pinKind, bottomLine, left, right);
}

/**
 * A slur from note a to note b (a = -1: coming in from the left edge;
 * b = line.length: running on past the right edge). Drawn as a tapered
 * curve on the notehead side, high enough to clear the notes it spans.
 */
function drawSlur(ctx: Ctx, line: Ext[], a: number, b: number, left: number, right: number) {
  const ext = line.slice(Math.max(0, a), Math.min(b, line.length - 1) + 1).filter((p) => !p.e.rest);
  if (!ext.length) return;
  const above = !ext.every((x) => x.up); // stems up: the slur goes under the heads
  const end = (x: Ext) => ({
    x: x.x + x.width / 2,
    y: above ? (x.up ? x.top - 4 : x.top - 5) : (x.up ? x.bottom + 5 : x.bottom + 4),
  });
  const first = a >= 0 ? end(line[a]) : null;
  const last = b < line.length ? end(line[b]) : null;
  const p1 = first ?? { x: left - 6, y: (last ?? end(ext[0])).y };
  const p2 = last ?? { x: right, y: p1.y };
  if (p2.x - p1.x < 6) return;
  const dir = above ? -1 : 1;
  const len = p2.x - p1.x;
  // Bow enough to clear every note in between.
  let bow = Math.min(18, Math.max(6, len * 0.08));
  for (const x of ext) {
    const t = (x.x + x.width / 2 - p1.x) / len;
    if (t <= 0.05 || t >= 0.95) continue;
    const lineY = p1.y + (p2.y - p1.y) * t;
    const edge = above ? x.top - 4 : x.bottom + 4;
    const need = (dir * (edge - lineY)) / (3 * t * (1 - t));
    if (need > bow) bow = Math.min(40, need);
  }
  const c1x = p1.x + len * 0.25;
  const c2x = p1.x + len * 0.75;
  const thick = Math.min(2, 1 + len / 200);
  ctx.beginPath();
  ctx.moveTo(p1.x, p1.y);
  ctx.bezierCurveTo(c1x, p1.y + dir * bow * 1.33, c2x, p2.y + dir * bow * 1.33, p2.x, p2.y);
  ctx.bezierCurveTo(c2x, p2.y + dir * (bow * 1.33 + thick), c1x, p1.y + dir * (bow * 1.33 + thick), p1.x, p1.y);
  ctx.closePath();
  ctx.fill();
}

/** A hairpin under the staff, from note a to note b (with the same edge conventions as slurs). */
function drawHairpin(ctx: Ctx, line: Ext[], a: number, b: number, kind: Hairpin, bottomLine: number, left: number, right: number) {
  const span = line.slice(Math.max(0, a), Math.min(b, line.length - 1) + 1);
  if (!span.length) return;
  const low = Math.max(bottomLine + 20, ...span.filter((p) => !p.e.rest).map((p) => p.bottom + 12));
  ctx.setFont('Bravura', '24px');
  const dynWidth = (e: Event) => (e.dynamic ? ctx.measureText(dynamicGlyphs(e.dynamic)).width + 8 : 0);
  const x1 = a >= 0 ? line[a].x - 2 + Math.max(dynWidth(line[a].e), 4) : left - 4;
  const x2 = b < line.length ? (line[b].e.dynamic ? line[b].x - 8 : line[b].x + 10) : right;
  if (x2 - x1 < 10) return;
  // Opening at each end, as a share of the full 10px: a hairpin that breaks across lines opens part-way.
  let o1 = 0;
  let o2 = 1;
  if (a < 0 && b >= line.length) [o1, o2] = [0.55, 0.8];
  else if (a < 0) o1 = 0.6;
  else if (b >= line.length) o2 = 0.6;
  if (kind === 'dim') [o1, o2] = [1 - o1, 1 - o2];
  const h = 5;
  ctx.setLineWidth(1.2);
  ctx.beginPath();
  ctx.moveTo(x1, low - h * o1);
  ctx.lineTo(x2, low - h * o2);
  ctx.moveTo(x1, low + h * o1);
  ctx.lineTo(x2, low + h * o2);
  ctx.stroke();
}

/** Room under a staff for a pedal line, below any dynamics and hairpins. */
const PEDAL_ROOM = 30;

/**
 * A sustain pedal under the staff, from note a (down) to the end of note b
 * (up), with the same edge conventions as slurs: "Ped." and a line that hooks
 * up where the pedal lifts. Where it lifts and goes straight down again, the
 * line peaks in a notch instead.
 */
function drawPedal(ctx: Ctx, line: Ext[], a: number, b: number, bottomLine: number, left: number, right: number) {
  const notes = line.filter((p) => !p.e.rest);
  const marks = line.some((p) => p.e.dynamic || p.e.hairpin || p.e.hairpinEnd);
  // One height for the whole line, under the lowest note and any dynamics.
  const y = Math.max(bottomLine + 24, ...notes.map((p) => p.bottom + 14)) + (marks ? 28 : 0);
  const notch = 8;
  ctx.setLineWidth(1.2);
  ctx.beginPath();
  let from: number;
  if (a < 0) {
    from = left - 4;
    ctx.moveTo(from, y);
  } else if (a > 0 && line[a - 1].e.pedalEnd) {
    // Changing pedal: carry on down from the notch's peak.
    from = line[a].x - 3;
    ctx.moveTo(from, y - notch);
    ctx.lineTo(from + 5, y);
  } else {
    const x = line[a].x - 3;
    ctx.setFont('Bravura', '22px');
    ctx.fillText('\uE650', x, y);
    from = x + ctx.measureText('\uE650').width + 3;
    ctx.moveTo(from, y);
  }
  if (b >= line.length) ctx.lineTo(right, y);
  else {
    const next = line[b + 1];
    const to = Math.max(from + 4, next ? next.x - 3 : right);
    if (next?.e.pedal) {
      ctx.lineTo(to - 5, y);
      ctx.lineTo(to, y - notch);
    } else {
      ctx.lineTo(to, y);
      ctx.lineTo(to, y - 10);
    }
  }
  ctx.stroke();
}
