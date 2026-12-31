import { engine } from '../audio/shared';
import type { NoteHandle } from '../audio/engine';
import {
  diatonic, DURATIONS, eventTicks, keyAlter, keyAt, KEY_NAMES, measureTicks, midiOf, MINOR_NAMES, pitchName, tempoAt, ticksOf,
  timeSigAt, type Articulation, type DurationValue, type Dynamic, type Event, type Hairpin, type NoteHead, type Pitch,
  type Score, type Step, type Technique,
} from './model';
import {
  addPart, appendMeasures, chromatic, cleanSpans, clefMiddle, createScore, deleteMeasure, displayFor, eraseAt, eventAt,
  fromDisplay, History, kitHead, letterPitch, nextLoc, octave, prevLoc, setDynamic, setKey, setTechnique, setTempo,
  setTimeSignature, slurOnto, spanOnto, makeTriplet, tupletAt, staffEvents, toDisplay, toggleArticulation, toggleSpan, togglePedal, pedalOnto, write, type Loc,
  absTick, clearRange, copyRange, flatStaves, locAt, paste, rangeEvents, scaleClip, type Clip, type Range,
} from './edit';
import { INSTRUMENTS, KIT_SOUNDS, TEMPLATES, instrumentById, kitSound } from './instruments';
import { dynamicGlyphs, hitTest, pitchAtY, ScoreView, type HighlightRange, type Layout, type SystemInfo } from './render';
import { buildTimeline } from './playback';
import { openMenu, menuIsOpen } from '../ui/menu';
import { enhanceSelect, refreshSelect } from '../ui/select';
import { glyphIcon, fitAllGlyphs } from '../ui/glyph';
import { installTooltips } from '../ui/tooltip';

const STORAGE_KEY = 'rastrum.score.v1';
const PREFS_KEY = 'rastrum.prefs.v1';
const CLIP_KEY = 'rastrum.clipboard.v1';

// Bring over a score, settings and clipboard saved under the app's earlier
// names, once, and remove the old copies.
for (const key of [STORAGE_KEY, PREFS_KEY, CLIP_KEY]) {
  for (const name of ['segno', 'quire']) {
    const old = key.replace(/^rastrum/, name);
    const saved = localStorage.getItem(old);
    if (saved !== null && localStorage.getItem(key) === null) localStorage.setItem(key, saved);
    localStorage.removeItem(old);
  }
}
const DEFAULT_PREFS: Prefs = { concert: false, layout: 'scroll', paper: true };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------- State ----------

let score: Score = loadSaved() ?? createScore({
  title: 'Untitled', composer: '', template: 'orchestra', keyFifths: 0, timeSig: [4, 4], tempo: 96, measures: 16,
});
const history = new History();
const prefs = loadPrefs();
let concert = prefs.concert;
let printing = false;
let inputMode = false;
let duration: DurationValue = 'q';
let dots = 0;
let selection: Loc | null = null;
let cursor: Loc | null = null;
let kitKey = 38;
/** While writing notes: S makes each new note join a slur, < or > a hairpin. */
let slurMode = false;
let hairpinMode: Hairpin | null = null;
/** While writing notes: P puts the pedal down for the notes still to come (fresh: none written under it yet). */
let pedalMode = false;
let pedalFresh = false;
/** The note value (and dot) chosen before a triplet was started: it comes back once the triplet is written. */
let afterTriplet: { dur: DurationValue; dots: number } | null = null;
/** A selected range: from the note it started on to the one it's been stretched to (`selection` follows the head). */
let range: { anchor: Loc; head: Loc } | null = null;
/** One note of the selected chord, on its own (its index in the event's notes): set by clicking it, or by adding it with Shift+letter. */
let headSel: { at: string; index: number } | null = null;
const locKey = (l: Loc) => `${l.part}:${l.staff}:${l.measure}:${l.tick}`;
/** The notes of the selected event that edits act on: the one chosen on its own, or all of them. */
function chosenHeads(e: Event): number[] {
  const one = selection && headSel && headSel.at === locKey(selection) && headSel.index < e.notes.length ? headSel.index : -1;
  return one >= 0 ? [one] : e.notes.map((_, i) => i);
}

/** Once the input cursor has left the triplet, go back to the note value from before it. */
function leaveTuplet() {
  if (!afterTriplet || !cursor) return;
  if (cursor.measure < score.measures && tupletAt(staffEvents(score, cursor), cursor.tick)) return;
  duration = afterTriplet.dur;
  dots = afterTriplet.dots;
  afterTriplet = null;
}
let systems: SystemInfo[] = [];
let fileHandle: FileSystemFileHandleLike | null = null;

const systemsEl = $('systems');
const sheetScroll = $('sheet-scroll');
const view = new ScoreView(systemsEl, $('staff-panel'));
const scoreView = $('view-score');

// ---------- Saving locally ----------

function loadSaved(): Score | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Score;
    return validScore(s) ? s : null;
  } catch {
    return null;
  }
}

function validScore(s: Score): boolean {
  return !!s && s.version === 1 && Array.isArray(s.parts) && Array.isArray(s.timeSig) &&
    s.parts.every((p) => INSTRUMENTS.some((i) => i.id === p.instrument) && p.staves.every((st) => st.length === s.measures));
}

interface Prefs {
  concert: boolean;
  layout: Layout;
  paper: boolean;
  /** How large the music is drawn (Ctrl+wheel). */
  zoom?: number;
}

function loadPrefs(): Prefs {
  try {
    return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}
const savePrefs = () => localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));

let saveTimer = 0;
function autosave() {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => localStorage.setItem(STORAGE_KEY, JSON.stringify(score)), 250);
}

// ---------- Editing helpers ----------

/** Make a change that can be undone. */
function commit(change: () => void) {
  history.push(score);
  change();
  cleanSpans(score);
  autosave();
  render();
}

const selectedEvent = (): Event | null => (selection ? eventAt(score, selection)?.event ?? null : null);
const isKit = (l: Loc | null) => !!l && !!instrumentById(score.parts[l.part]?.instrument ?? '')?.kit;

/** Move a location to the start of the event it falls in. */
function snap(l: Loc | null): Loc | null {
  if (!l || !score.parts[l.part] || l.measure >= score.measures) return null;
  const staffCount = score.parts[l.part].staves.length;
  const fixed = { ...l, staff: Math.min(l.staff, staffCount - 1) };
  const here = eventAt(score, fixed);
  return here ? { ...fixed, tick: here.start } : null;
}

/** The most recent note before (or at) a location on its staff, as displayed. */
/**
 * The note a letter's octave is chosen from: the one at the location (the note
 * being replaced), or failing that the most recent one before it on its staff.
 */
function previousPitch(l: Loc): Pitch | null {
  const d = displayFor(score, l.part, concert, l.measure);
  for (let m = l.measure; m >= 0; m--) {
    const evs = staffEvents(score, { ...l, measure: m });
    let t = 0;
    const starts = evs.map((e) => {
      const s = t;
      t += eventTicks(e);
      return s;
    });
    for (let i = evs.length - 1; i >= 0; i--) {
      if (m === l.measure && starts[i] > l.tick) continue;
      const e = evs[i];
      if (!e.rest && e.notes.length) {
        const top = [...e.notes].sort((a, b) => diatonic(b.pitch) - diatonic(a.pitch))[0];
        return toDisplay(top.pitch, d);
      }
    }
  }
  return null;
}

// ---------- Instrument ranges ----------

/** What each instrument's samples can play (MIDI keys, sounding pitch). */
let ranges: Record<string, [number, number]> = {};

const SHARP_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const keyName = (k: number) => `${SHARP_NAMES[((k % 12) + 12) % 12]}${Math.floor(k / 12) - 1}`;

/** Can this part play these pitches? Says why not in the status bar if it can't. */
function playable(part: number, pitches: Pitch[]): boolean {
  const inst = score.parts[part]?.instrument;
  const def = inst ? instrumentById(inst) : null;
  const r = inst ? ranges[inst] : undefined;
  if (!def || def.kit || !r) return true;
  if (pitches.every((p) => midiOf(p) >= r[0] && midiOf(p) <= r[1])) return true;
  const name = score.parts[part].name ?? def.name;
  const shift = !concert && def.transpose ? def.transpose.semitones : 0;
  const written = shift ? ` (written ${keyName(r[0] + shift)}–${keyName(r[1] + shift)})` : '';
  setHint(`Out of range: ${name} plays ${keyName(r[0])}–${keyName(r[1])}${written}.`);
  return false;
}

const outOfRange = (part: number, p: Pitch) => {
  const r = ranges[score.parts[part]?.instrument ?? ''];
  return !!r && !instrumentById(score.parts[part].instrument).kit && (midiOf(p) < r[0] || midiOf(p) > r[1]);
};

// ---------- Commands ----------

function writeAt(notes: NoteHead[] | null) {
  const at = inputMode ? cursor : selection;
  if (!at) return;
  if (notes && !playable(at.part, notes.map((n) => n.pitch))) return;
  commit(() => {
    if (!inputMode && selection) {
      // Changing the selected note or rest in place.
      const e = selectedEvent();
      if (e && notes && !e.rest) {
        e.notes = notes;
        return;
      }
      const r = write(score, at, e?.dur ?? duration, e?.dots ?? dots, notes);
      selection = snap(r.first);
      return;
    }
    const r = write(score, at, duration, dots, notes);
    joinSpans(r.first);
    selection = snap(r.first);
    cursor = snap(r.next) ?? r.next;
    leaveTuplet();
  });
  ensureVisible();
  preview();
}

/** In input mode, a note just written joins the slur or hairpin being written. */
function joinSpans(l: Loc) {
  if (slurMode) slurOnto(score, l);
  if (hairpinMode) spanOnto(score, l, hairpinMode);
  if (pedalMode) {
    pedalOnto(score, l, pedalFresh);
    pedalFresh = false;
  }
}

const PEDAL_HINT = 'Only the piano, celesta and vibraphone have a sustain pedal.';
const hasPedal = (part: number) => !!instrumentById(score.parts[part]?.instrument ?? '')?.pedal;

/** P: the sustain pedal, on the selected note or range, or (while writing) for the notes still to come. */
function pedalCmd() {
  if (inputMode) {
    if (cursor && !hasPedal(cursor.part)) return setHint(PEDAL_HINT);
    pedalMode = !pedalMode;
    pedalFresh = pedalMode;
    render();
    setHint(pedalMode ? 'Pedal down: the notes you write now are pedalled. Press P again to lift it (twice, to change pedal).' : 'Pedal lifted.');
    return;
  }
  const r = rangeBounds();
  if (r) {
    const lines = rangeEvents(score, r).filter((l, i) => l.length && hasPedal(r.staves[i][0])).map((l) => l.map((x) => x.e));
    if (!lines.length) return setHint(PEDAL_HINT);
    const has = lines.every((l) => l[0].pedal && l[l.length - 1].pedalEnd && l.slice(1).every((e) => !e.pedal));
    commit(() => {
      for (const l of lines) {
        for (const e of l) {
          delete e.pedal;
          delete e.pedalEnd;
        }
        if (has) continue;
        l[0].pedal = true;
        l[l.length - 1].pedalEnd = true;
      }
    });
    setHint(`Pedal ${has ? 'removed' : 'added'}.`);
    return;
  }
  if (!selection) return;
  if (!hasPedal(selection.part)) return setHint(PEDAL_HINT);
  const at = selection;
  let message = '';
  commit(() => { message = togglePedal(score, at); });
  if (message) setHint(`${message}.`);
}

// ---------- Ranges ----------

/** The selected range as a block of time across staves, if there is one. */
function rangeBounds(): Range | null {
  if (!range) return null;
  const a = eventAt(score, range.anchor);
  const h = eventAt(score, range.head);
  if (!a || !h) return null;
  const flat = flatStaves(score);
  const ia = flat.findIndex(([p, st]) => p === range!.anchor.part && st === range!.anchor.staff);
  const ih = flat.findIndex(([p, st]) => p === range!.head.part && st === range!.head.staff);
  if (ia < 0 || ih < 0) return null;
  const sa = absTick(score, range.anchor.measure, a.start);
  const sh = absTick(score, range.head.measure, h.start);
  return {
    staves: flat.slice(Math.min(ia, ih), Math.max(ia, ih) + 1),
    start: Math.min(sa, sh),
    end: Math.max(sa + eventTicks(a.event), sh + eventTicks(h.event)),
  };
}

/** Where the range starts, on its top staff. */
function rangeStart(r: Range): Loc {
  return snap(locAt(score, r.staves[0][0], r.staves[0][1], r.start))!;
}

/** Select a block of time across staves (as from copying or pasting). */
function selectRange(r: Range) {
  const top = r.staves[0];
  const bottom = r.staves[r.staves.length - 1];
  const anchor = snap(locAt(score, top[0], top[1], r.start));
  const head = snap(locAt(score, bottom[0], bottom[1], r.end - 1));
  range = anchor && head ? { anchor, head } : null;
  selection = head ?? anchor;
}

/** Stretch the selection to a location (Shift+click, Shift+arrows). */
function extendTo(to: Loc | null) {
  if (!to || inputMode) return;
  range = { anchor: range?.anchor ?? selection ?? to, head: to };
  selection = to;
  render();
  ensureVisible();
}

/** Shift+← →: a note at a time; with Ctrl, to the end (or start) of the bar, then a bar at a time. */
function extendBy(dir: 1 | -1, bar: boolean) {
  const head = range?.head ?? selection;
  if (!head) return;
  if (!bar) return extendTo(dir === 1 ? nextLoc(score, head) : prevLoc(score, head));
  const evs = staffEvents(score, head);
  const lastTick = measureTicks(score, head.measure) - eventTicks(evs[evs.length - 1]);
  if (dir === 1) {
    if (head.tick < lastTick) return extendTo({ ...head, tick: lastTick });
    if (head.measure + 1 >= score.measures) return;
    const next = staffEvents(score, { ...head, measure: head.measure + 1 });
    return extendTo({ ...head, measure: head.measure + 1, tick: measureTicks(score, head.measure + 1) - eventTicks(next[next.length - 1]) });
  }
  if (head.tick > 0) return extendTo({ ...head, tick: 0 });
  if (head.measure > 0) extendTo({ ...head, measure: head.measure - 1, tick: 0 });
}

/** Shift+↑ ↓: take in the staff above or below. */
function extendStaff(dir: 1 | -1) {
  const head = range?.head ?? selection;
  if (!head) return;
  const flat = flatStaves(score);
  const i = flat.findIndex(([p, st]) => p === head.part && st === head.staff);
  const j = Math.max(0, Math.min(flat.length - 1, i + dir));
  extendTo(snap({ part: flat[j][0], staff: flat[j][1], measure: head.measure, tick: head.tick }));
}

/** A whole bar on one staff (Ctrl+click). */
function selectBar(l: Loc) {
  const evs = staffEvents(score, l);
  range = { anchor: { ...l, tick: 0 }, head: { ...l, tick: measureTicks(score, l.measure) - eventTicks(evs[evs.length - 1]) } };
  selection = range.head;
  render();
}

/** Ctrl+A: everything. */
function selectAll() {
  if (!score.parts.length) return;
  const flat = flatStaves(score);
  selectRange({ staves: flat, start: 0, end: absTick(score, score.measures, 0) });
  render();
}

/** The notes (not rests) in the range, with where they are. */
const rangeNotes = (r: Range) => rangeEvents(score, r).flat().filter((x) => !x.e.rest);

/** Change the pitch of every note in the range, if every instrument can still play them. */
function rangePitches(r: Range, change: (shown: Pitch) => Pitch) {
  const plan: { n: NoteHead; to: Pitch }[] = [];
  const byPart = new Map<number, Pitch[]>();
  for (const { e, loc } of rangeNotes(r)) {
    if (isKit(loc)) continue;
    const d = displayFor(score, loc.part, concert, loc.measure);
    for (const n of e.notes) {
      const to = fromDisplay(change(toDisplay(n.pitch, d)), d);
      plan.push({ n, to });
      byPart.set(loc.part, [...(byPart.get(loc.part) ?? []), to]);
    }
  }
  if (!plan.length) return;
  for (const [part, pitches] of byPart) if (!playable(part, pitches)) return;
  const ids = plan.map((x) => x.n);
  commit(() => {
    // The score object is the same one, so the planned heads are still the live ones.
    ids.forEach((n, i) => (n.pitch = plan[i].to));
  });
}

function rangeArticulation(r: Range, a: Articulation) {
  const notes = rangeNotes(r);
  if (!notes.length) return;
  const all = notes.every(({ e }) => e.articulations?.includes(a));
  commit(() => {
    for (const { e } of notes) if (all || !e.articulations?.includes(a)) toggleArticulation(e, a);
  });
}

/** A dynamic or technique on a range goes on the first note (or rest) of each staff. */
function rangeFirst(r: Range, fn: (e: Event) => void) {
  const firsts = rangeEvents(score, r).map((evs) => evs.find((x) => !x.e.rest) ?? evs[0]).filter(Boolean);
  commit(() => firsts.forEach(({ e }) => fn(e)));
}

/** S, < and > on a range: one slur or hairpin across it on each staff (again, to take it away). */
function rangeSpan(r: Range, kind: 'slur' | Hairpin) {
  const name = kind === 'slur' ? 'Slur' : kind === 'cresc' ? 'Crescendo' : 'Diminuendo';
  const lines = rangeEvents(score, r).map((evs) => (kind === 'slur' ? evs.filter((x) => !x.e.rest) : evs).map((x) => x.e));
  const usable = lines.filter((l) => l.length >= 2);
  if (!usable.length) {
    setHint(kind === 'slur' ? 'A slur needs at least two notes.' : 'A hairpin needs at least two notes or rests.');
    return;
  }
  const has = usable.every((l) => (kind === 'slur' ? l[0].slurStart && l[l.length - 1].slurEnd : l[0].hairpin === kind && l[l.length - 1].hairpinEnd));
  commit(() => {
    for (const l of usable) {
      for (const e of l) {
        if (kind === 'slur') {
          delete e.slurStart;
          delete e.slurEnd;
        } else {
          delete e.hairpin;
          delete e.hairpinEnd;
        }
      }
      if (has) continue;
      if (kind === 'slur') {
        l[0].slurStart = true;
        l[l.length - 1].slurEnd = true;
      } else {
        l[0].hairpin = kind;
        l[l.length - 1].hairpinEnd = true;
      }
    }
  });
  setHint(`${name} ${has ? 'removed' : 'added'}.`);
}

/** The range, or failing that the selected note, as a block to copy. */
function copySource(): Range | null {
  const r = rangeBounds();
  if (r) return r;
  if (!selection) return null;
  const here = eventAt(score, selection);
  if (!here) return null;
  const start = absTick(score, selection.measure, here.start);
  return { staves: [[selection.part, selection.staff]], start, end: start + eventTicks(here.event) };
}

function describe(r: Range) {
  const a = locAt(score, 0, 0, r.start).measure + 1;
  const b = locAt(score, 0, 0, r.end - 1).measure + 1;
  return `${a === b ? `bar ${a}` : `bars ${a}–${b}`}${r.staves.length > 1 ? `, ${r.staves.length} staves` : ''}`;
}

function copyCmd(cut: boolean) {
  const r = copySource();
  if (!r) return;
  const clip = copyRange(score, r);
  localStorage.setItem(CLIP_KEY, JSON.stringify(clip));
  if (cut) commit(() => r.staves.forEach(([p, st]) => clearRange(score, p, st, r.start, r.end)));
  setHint(`${cut ? 'Cut' : 'Copied'} ${describe(r)}. Select where it should go and press Ctrl+V.`);
}

/** Paste the clip and select what landed, saying about anything that didn't fit. */
function pasteClip(clip: Clip, at: Loc, verb = 'Pasted') {
  let res: ReturnType<typeof paste> | null = null;
  commit(() => {
    res = paste(score, clip, at);
    selectRange(res.range);
  });
  const r = res as ReturnType<typeof paste> | null;
  if (!r) return;
  const notes: string[] = [];
  const outside = new Map<number, number>();
  for (const { e, loc } of rangeNotes(r.range))
    for (const n of e.notes) if (outOfRange(loc.part, n.pitch)) outside.set(loc.part, (outside.get(loc.part) ?? 0) + 1);
  for (const [part, count] of outside) {
    const name = score.parts[part].name ?? instrumentById(score.parts[part].instrument).name;
    notes.push(`${count} note${count > 1 ? 's are' : ' is'} out of range for ${name} (in red)`);
  }
  if (r.lost) notes.push(`${r.lost} triplet${r.lost > 1 ? 's' : ''} would have crossed a barline, so became rests`);
  if (r.skipped) notes.push('percussion and pitched music don’t paste into each other, so those staves are rests');
  setHint(`${verb} ${describe(r.range)}.${notes.length ? ` ${notes.join('; ')}.` : ''}`);
}

function pasteCmd() {
  const text = localStorage.getItem(CLIP_KEY);
  if (!text) {
    setHint('Nothing copied yet: select some music and press Ctrl+C.');
    return;
  }
  const r = rangeBounds();
  const at = r ? rangeStart(r) : inputMode ? cursor : selection;
  if (!at) {
    setHint('Select where to paste first.');
    return;
  }
  if (inputMode) toggleInput(false);
  pasteClip(JSON.parse(text) as Clip, at);
}

/** Q and W: halve or double every note value in the selection (in input mode, the value you write with). */
function scaleCmd(factor: 0.5 | 2) {
  if (inputMode) {
    const d = DURATIONS[DURATIONS.indexOf(duration) + (factor === 2 ? -1 : 1)];
    if (d) setDuration(d);
    return;
  }
  const r = copySource();
  if (!r) return;
  const scaled = scaleClip(copyRange(score, r), factor);
  if (typeof scaled === 'string') {
    setHint(`${scaled}.`);
    return;
  }
  const at = locAt(score, r.staves[0][0], r.staves[0][1], r.start);
  // Halving leaves the rest of the old space as rests; doubling writes over what follows.
  const cleared = () => r.staves.forEach(([p, st]) => clearRange(score, p, st, r.start, r.end, true));
  history.push(score);
  cleared();
  const res = paste(score, scaled, at);
  selectRange(res.range);
  cleanSpans(score);
  autosave();
  render();
  setHint(`${factor === 2 ? 'Doubled' : 'Halved'} the note values: ${describe(res.range)}.${res.lost ? ` ${res.lost} triplet${res.lost > 1 ? 's' : ''} crossed a barline, so became rests.` : ''}`);
}

/**
 * Triplet (Alt+3): while writing, three notes of the next shorter value in
 * the time of the chosen one, which then become the value you write with;
 * on a selected note, that note becomes a triplet, keeping its pitch first.
 */
function tripletCmd() {
  const at = inputMode ? cursor : selection;
  if (!at) return;
  const e = selectedEvent();
  const fromNote = !inputMode && e;
  if (fromNote && (e.dots || e.fullBar)) {
    setHint('Triplets are made from undotted notes: choose a plain value first.');
    return;
  }
  const total = fromNote ? e.dur : duration;
  const heads = fromNote && !e.rest ? e.notes : null;
  const why = makeTriplet(structuredClone(score), at, total, heads);
  if (why) {
    setHint(`${why}.`);
    return;
  }
  commit(() => { makeTriplet(score, at, total, heads); });
  const inner = DURATIONS[DURATIONS.indexOf(total) + 1];
  if (inputMode) {
    afterTriplet ??= { dur: duration, dots };
    duration = inner;
    dots = 0;
    render();
  }
  setHint(`Triplet: three ${DUR_NAMES[inner].toLowerCase()}s in the time of one ${DUR_NAMES[total].toLowerCase()}.${inputMode ? ' Write its notes now.' : ''}`);
}

/** S, < and >: on the selected note, or (while writing) for the notes still to come. */
function spanCmd(kind: 'slur' | Hairpin) {
  const name = kind === 'slur' ? 'Slur' : kind === 'cresc' ? 'Crescendo' : 'Diminuendo';
  if (inputMode) {
    if (kind === 'slur') slurMode = !slurMode;
    else hairpinMode = hairpinMode === kind ? null : kind;
    const on = kind === 'slur' ? slurMode : hairpinMode === kind;
    render();
    setHint(on
      ? `${name}: the notes you write now join it, from the last note. Press ${kind === 'slur' ? 'S' : kind === 'cresc' ? '<' : '>'} again to end it.`
      : `${name} ended.`);
    return;
  }
  const r = rangeBounds();
  if (r) return rangeSpan(r, kind);
  if (!selection) return;
  const at = selection;
  let message = '';
  commit(() => { message = toggleSpan(score, at, kind); });
  if (message) setHint(`${message}.`);
}

/**
 * A letter key: the note nearest the one before (dir: the one above or below it instead, with Alt).
 * addToChord: add it to the selected chord, above its highest note ('top'), or above or below the
 * chord note selected on its own ('above', 'below'; the chord's highest or lowest when there isn't one).
 */
function letter(step: Step, addToChord: false | 'top' | 'above' | 'below', dir: 1 | -1 | 0 = 0) {
  const at = inputMode ? cursor : selection;
  if (!at) return;
  if (isKit(at)) {
    const head = kitHead(kitKey);
    if (addToChord) addHead(head);
    else writeAt([head]);
    return;
  }
  const d = displayFor(score, at.part, concert, at.measure);
  const clef = d.def.clefs[at.staff];
  if (addToChord) {
    const e = selectedEvent();
    if (!e || e.rest) return;
    const shown = e.notes.map((n) => toDisplay(n.pitch, d));
    const one = chosenHeads(e);
    const below = addToChord === 'below';
    const ref = addToChord !== 'top' && one.length === 1
      ? shown[one[0]]
      : [...shown].sort((a, b) => (below ? diatonic(a) - diatonic(b) : diatonic(b) - diatonic(a)))[0];
    // The nearest one strictly above (or below) the reference note.
    let p: Pitch = { step, octave: ref.octave, alter: keyAlter(d.keyFifths, step) };
    if (below) {
      while (diatonic(p) >= diatonic(ref)) p = { ...p, octave: p.octave - 1 };
    } else {
      while (diatonic(p) <= diatonic(ref)) p = { ...p, octave: p.octave + 1 };
    }
    addHead({ pitch: fromDisplay(p, d) });
    return;
  }
  const prev = previousPitch(at);
  let p = letterPitch(step, prev, d, clefMiddle(clef));
  if (dir) {
    // Alt: strictly below the note before; Alt+Shift: strictly above it.
    const ref = diatonic(prev ?? clefMiddle(clef));
    while (dir < 0 ? diatonic(p) >= ref : diatonic(p) <= ref) p = octave(p, dir);
    while (dir < 0 ? diatonic(octave(p, 1)) < ref : diatonic(octave(p, -1)) > ref) p = octave(p, dir < 0 ? 1 : -1);
  } else if (outOfRange(at.part, fromDisplay(p, d))) {
    // The nearest octave may be out of range when another one isn't: use the closest one that plays.
    const alt = [octave(p, 1), octave(p, -1), octave(octave(p, 1), 1), octave(octave(p, -1), -1)]
      .find((q) => !outOfRange(at.part, fromDisplay(q, d)));
    if (alt) p = alt;
  }
  writeAt([{ pitch: fromDisplay(p, d) }]);
}

function addHead(head: NoteHead) {
  const e = selectedEvent();
  if (!e || e.rest) return;
  if (e.notes.some((n) => midiOf(n.pitch) === midiOf(head.pitch) && n.sound === head.sound)) return;
  if (selection && !playable(selection.part, [head.pitch])) return;
  if (selection) headSel = { at: locKey(selection), index: e.notes.length };
  commit(() => e.notes.push(head));
  preview();
}

function restCmd() {
  if (rangeBounds()) return restCmd2();
  if (inputMode) writeAt(null);
  else if (selection) commit(() => eraseAt(score, selection!));
}

function transposeSelection(dir: 1 | -1, byOctave: boolean) {
  const r = rangeBounds();
  if (r) return rangePitches(r, (p) => (byOctave ? octave(p, dir) : chromatic(p, dir)));
  const e = selectedEvent();
  if (!e || e.rest || !selection) return;
  const sel = selection;
  const chosen = chosenHeads(e);
  if (isKit(sel)) {
    commit(() => {
      for (const n of chosen.map((i) => e.notes[i])) {
        const i = KIT_SOUNDS.findIndex((k) => k.key === n.sound);
        const k = KIT_SOUNDS[(i + dir + KIT_SOUNDS.length) % KIT_SOUNDS.length];
        Object.assign(n, kitHead(k.key));
        kitKey = k.key;
      }
    });
    preview();
    return;
  }
  const d = displayFor(score, sel.part, concert, sel.measure);
  const moved = chosen.map((i) => {
    const shown = toDisplay(e.notes[i].pitch, d);
    return fromDisplay(byOctave ? octave(shown, dir) : chromatic(shown, dir), d);
  });
  if (!playable(sel.part, moved) || clashes(e, chosen, moved)) return;
  commit(() => chosen.forEach((i, j) => (e.notes[i].pitch = moved[j])));
  preview();
}

/** Moving one note of a chord onto another note already in it is refused. */
function clashes(e: Event, chosen: number[], moved: Pitch[]): boolean {
  if (chosen.length === e.notes.length) return false;
  const others = new Set(e.notes.filter((_, i) => !chosen.includes(i)).map((n) => midiOf(n.pitch)));
  if (!moved.some((p) => others.has(midiOf(p)))) return false;
  setHint('That note is already in the chord.');
  return true;
}

function setAccidental(alter: number) {
  const r = rangeBounds();
  if (r) return rangePitches(r, (p) => ({ ...p, alter }));
  const e = selectedEvent();
  if (!e || e.rest || !selection || isKit(selection)) return;
  const d = displayFor(score, selection.part, concert, selection.measure);
  const chosen = chosenHeads(e);
  const changed = chosen.map((i) => fromDisplay({ ...toDisplay(e.notes[i].pitch, d), alter }, d));
  if (!playable(selection.part, changed) || clashes(e, chosen, changed)) return;
  commit(() => chosen.forEach((i, j) => (e.notes[i].pitch = changed[j])));
  preview();
}

function setDuration(dur: DurationValue) {
  duration = dur;
  afterTriplet = null; // a value chosen by hand stays
  dots = 0; // a new note value starts undotted, as in MuseScore
  if (!inputMode && selection) {
    const e = selectedEvent();
    if (e) {
      const at = selection;
      commit(() => {
        const r = write(score, at, dur, e.fullBar ? 0 : e.dots, e.rest ? null : e.notes, {
          articulations: e.articulations, arpeggio: e.arpeggio, dynamic: e.dynamic, technique: e.technique, pedal: e.pedal, pedalEnd: e.pedalEnd,
        });
        selection = snap(r.first);
      });
      return;
    }
  }
  render();
}

function toggleDot() {
  dots = dots ? 0 : 1;
  if (!inputMode && selection) {
    const e = selectedEvent();
    if (e && !e.fullBar) {
      const at = selection;
      const newDots = e.dots ? 0 : 1;
      dots = newDots;
      commit(() => {
        const r = write(score, at, e.dur, newDots, e.rest ? null : e.notes, {
          articulations: e.articulations, arpeggio: e.arpeggio, dynamic: e.dynamic, technique: e.technique, pedal: e.pedal, pedalEnd: e.pedalEnd,
        });
        selection = snap(r.first);
      });
      return;
    }
  }
  render();
}

function tieCmd() {
  const e = selectedEvent();
  if (!e || e.rest || !selection) return;
  if (inputMode && cursor) {
    const heads = e.notes.map((n) => ({ ...n, tie: false }));
    commit(() => {
      for (const n of e.notes) n.tie = true;
      const r = write(score, cursor!, duration, dots, heads);
      joinSpans(r.first);
      selection = snap(r.first);
      cursor = snap(r.next) ?? r.next;
      leaveTuplet();
    });
    ensureVisible();
    return;
  }
  const on = !e.notes.every((n) => n.tie);
  commit(() => {
    for (const n of e.notes) n.tie = on;
  });
}

/** An articulation: on a range, every note gets it (or, if they all have it, loses it). */
function artCmd(a: Articulation) {
  const r = rangeBounds();
  if (r) return rangeArticulation(r, a);
  markCmd((ev) => toggleArticulation(ev, a));
}

/** R: roll the selected chord, or every chord selected (again, to stop rolling them). */
function arpeggioCmd() {
  const r = rangeBounds();
  const chords = (r ? rangeNotes(r).map(({ e }) => e) : [selectedEvent()]).filter((e): e is Event => !!e && !e.rest && e.notes.length > 1);
  if (!chords.length) return setHint('A rolled chord needs two notes or more: Shift+letter adds one.');
  const on = !chords.every((e) => e.arpeggio);
  commit(() => chords.forEach((e) => (on ? (e.arpeggio = true) : delete e.arpeggio)));
  setHint(on ? 'Rolled: its notes play quickly from the bottom up.' : 'Not rolled.');
}

function markCmd(fn: (e: Event) => void, notesOnly = true) {
  const r = rangeBounds();
  if (r) return notesOnly ? commit(() => rangeNotes(r).forEach(({ e }) => fn(e))) : rangeFirst(r, fn);
  const e = selectedEvent();
  if (!e || (notesOnly && e.rest)) return;
  commit(() => fn(e));
}

function moveSelection(dir: 1 | -1) {
  range = null;
  const from = inputMode ? cursor ?? selection : selection;
  if (!from) {
    selectFirst();
    return;
  }
  const to = dir === 1 ? nextLoc(score, from) : prevLoc(score, from);
  if (!to) return;
  if (inputMode) {
    cursor = to;
    leaveTuplet();
  }
  selection = to;
  render();
  ensureVisible();
  if (!inputMode) preview();
}

/** Alt+→: to the start of the next bar. Alt+←: to the start of this bar, or from there the one before. */
function moveBar(dir: 1 | -1) {
  range = null;
  const from = inputMode ? cursor ?? selection : selection;
  if (!from) {
    selectFirst();
    return;
  }
  let measure = from.measure;
  if (dir === 1) measure++;
  else if (from.tick === 0) measure--;
  if (measure < 0 || measure >= score.measures) return;
  const to: Loc = { ...from, measure, tick: 0 };
  if (inputMode) {
    cursor = to;
    leaveTuplet();
  }
  selection = to;
  render();
  ensureVisible();
  if (!inputMode) preview();
}

function moveStaff(dir: 1 | -1) {
  range = null;
  const from = inputMode ? cursor ?? selection : selection;
  if (!from) return;
  const flat: [number, number][] = [];
  score.parts.forEach((p, pi) => p.staves.forEach((_, si) => flat.push([pi, si])));
  const i = flat.findIndex(([p, s]) => p === from.part && s === from.staff);
  const j = Math.max(0, Math.min(flat.length - 1, i + dir));
  const to = snap({ part: flat[j][0], staff: flat[j][1], measure: from.measure, tick: from.tick });
  if (!to) return;
  if (inputMode) cursor = to;
  selection = to;
  render();
  ensureVisible();
}

function selectFirst() {
  if (!score.parts.length) return;
  selection = { part: 0, staff: 0, measure: 0, tick: 0 };
  if (inputMode) cursor = { ...selection };
  render();
}

function toggleInput(on = !inputMode) {
  inputMode = on;
  if (on) range = null;
  slurMode = false;
  hairpinMode = null;
  pedalMode = false;
  afterTriplet = null;
  if (inputMode) {
    cursor = selection ? { ...selection } : score.parts.length ? { part: 0, staff: 0, measure: 0, tick: 0 } : null;
    if (!selection && cursor) selection = { ...cursor };
  } else cursor = null;
  render();
}

function undo() {
  const prev = history.undo(score);
  if (prev) {
    score = prev;
    selection = snap(selection);
    cursor = inputMode ? snap(cursor) : null;
    autosave();
    render();
  }
}
function redo() {
  const next = history.redo(score);
  if (next) {
    score = next;
    selection = snap(selection);
    cursor = inputMode ? snap(cursor) : null;
    autosave();
    render();
  }
}

// ---------- Hearing notes as you write ----------

const loaded = new Set<string>();
let available: Record<string, string[]> | null = null;

async function ensureLoaded(instrument: string, articulation: string, keys: number[]) {
  const need = keys.filter((k) => !loaded.has(`${instrument}:${articulation}:${k}`));
  if (!need.length) return;
  await engine.load(instrument, articulation, need);
  for (const k of need) loaded.add(`${instrument}:${articulation}:${k}`);
}

async function preview() {
  const e = selectedEvent();
  if (!e || e.rest || !selection) return;
  const part = score.parts[selection.part];
  const def = instrumentById(part.instrument);
  const keys = e.notes.map((n) => (def.kit ? n.sound ?? 38 : midiOf(n.pitch)));
  try {
    if (engine.ctx.state !== 'running') await engine.resume();
    await ensureLoaded(part.instrument, 'sustain', keys);
    for (const key of keys) {
      engine.playNote({ instrument: part.instrument, articulation: 'sustain', key, velocity: 80, duration: 0.7 });
    }
  } catch {
    // Out of the instrument's range or not loaded: stay quiet.
  }
}

// ---------- Playback ----------

let playing: { stop: () => void } | null = null;
const playCursor = document.createElement('div');
playCursor.className = 'play-cursor';

async function play() {
  if (playing) {
    playing.stop();
    return;
  }
  const playBtn = document.querySelector<HTMLButtonElement>('[data-cmd="play"]')!;
  if (engine.ctx.state !== 'running') await engine.resume();
  available ??= Object.fromEntries((await engine.index()).map((i) => [i.id, i.articulations]));
  const r = rangeBounds();
  const from = r ? rangeStart(r).measure : selection?.measure ?? 0;
  const tl = buildTimeline(score, available, from);
  if (!tl.notes.length) {
    setHint('Nothing to play yet: write some notes first.');
    return;
  }

  // Load just the samples this passage uses.
  const groups = new Map<string, Set<number>>();
  for (const n of tl.notes) {
    const id = `${n.instrument}\u0000${n.articulation}`;
    if (!groups.has(id)) groups.set(id, new Set());
    groups.get(id)!.add(n.key);
  }
  let cancelled = false;
  playing = { stop: () => { cancelled = true; } };
  playBtn.textContent = '■ Stop';
  let done = 0;
  for (const [id, keys] of groups) {
    if (cancelled) break;
    const [inst, art] = id.split('\u0000');
    setHint(`Loading sounds… ${Math.round((done / groups.size) * 100)}%`);
    try {
      await ensureLoaded(inst, art, [...keys]);
    } catch (err) {
      console.warn(err);
    }
    done++;
  }
  if (cancelled) {
    finish();
    return;
  }
  setHint('');

  const t0 = engine.now + 0.15;
  const handles: { h: NoteHandle; end: number }[] = [];
  let idx = 0;
  const scheduler = window.setInterval(() => {
    const horizon = engine.now + 0.8;
    while (idx < tl.notes.length && t0 + tl.notes[idx].time < horizon) {
      const n = tl.notes[idx++];
      try {
        const h = engine.playNote({
          instrument: n.instrument, articulation: n.articulation, key: n.key, velocity: n.velocity,
          time: t0 + n.time, duration: n.duration, legato: n.legato, release: n.release,
          expression: n.expression, motor: n.motor, peakAt: n.peakAt,
        });
        if (h) handles.push({ h, end: t0 + n.time + n.duration });
      } catch {
        // A note outside the samples' range: skip it.
      }
    }
    // Forget notes that have finished.
    for (let i = handles.length - 1; i >= 0; i--) if (handles[i].end < engine.now - 5) handles.splice(i, 1);
  }, 60);

  sheetScroll.querySelector('.sheet')!.appendChild(playCursor);
  let raf = 0;
  let lastSystem: SystemInfo | null = null;
  const frame = () => {
    const elapsed = engine.now - t0;
    if (elapsed > tl.length + 0.3) {
      stop();
      return;
    }
    const { measure: m, tick: inBar } = tl.at(Math.max(0, elapsed));
    const mLen = measureTicks(score, m);
    const sys = systems.find((s) => m >= s.firstMeasure && m <= s.lastMeasure);
    const col = sys?.timeline.get(m);
    if (sys && col) {
      const pts = col.points;
      let x = col.x0;
      if (pts.length) {
        // Interpolate between the notes on either side of now.
        let a: [number, number] = [0, col.x0];
        let b: [number, number] = [mLen, col.x1];
        for (const p of pts) {
          if (p[0] <= inBar && p[0] >= a[0]) a = p;
          if (p[0] > inBar && p[0] < b[0]) b = p;
        }
        x = a[1] + ((inBar - a[0]) / Math.max(1, b[0] - a[0])) * (b[1] - a[1]);
      }
      const sheet = sheetScroll.querySelector('.sheet') as HTMLElement;
      const svgRect = sys.svg.getBoundingClientRect();
      const sheetRect = sheet.getBoundingClientRect();
      const scale = svgRect.width / Number(sys.svg.getAttribute('viewBox')!.split(' ')[2]);
      // Measured on screen; placed inside the sheet, which is zoomed.
      const z = zoomLevel();
      playCursor.style.left = `${(svgRect.left - sheetRect.left + x * scale) / z}px`;
      playCursor.style.top = `${(svgRect.top - sheetRect.top + (sys.top - 20) * scale) / z}px`;
      playCursor.style.height = `${((sys.bottom - sys.top + 40) * scale) / z}px`;
      if (prefs.layout === 'scroll') {
        // Turn the page sideways: when the cursor nears the right edge, bring it back near the left.
        const view = sheetScroll.getBoundingClientRect();
        const cx = svgRect.left + x * scale;
        const leftEdge = view.left + scorePanelWidth();
        if (cx > view.right - 60 || cx < leftEdge) sheetScroll.scrollBy({ left: cx - leftEdge - 60, behavior: 'smooth' });
      } else if (sys !== lastSystem) {
        lastSystem = sys;
        const view = sheetScroll.getBoundingClientRect();
        if (svgRect.top < view.top || svgRect.top + Math.min(svgRect.height, view.height) > view.bottom) {
          sheetScroll.scrollBy({ top: svgRect.top - view.top - 24, behavior: 'smooth' });
        }
      }
    }
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);

  function stop() {
    clearInterval(scheduler);
    cancelAnimationFrame(raf);
    const now = engine.now;
    for (const { h } of handles) h.stop(now, true);
    finish();
  }
  function finish() {
    playCursor.remove();
    playing = null;
    playBtn.textContent = '▶ Play';
  }
  playing = { stop };
}

// ---------- Files ----------

interface FileSystemFileHandleLike {
  name: string;
  createWritable(): Promise<{ write(data: Blob): Promise<void>; close(): Promise<void> }>;
  getFile(): Promise<File>;
}
type PickerWindow = Window & {
  showSaveFilePicker?: (o: object) => Promise<FileSystemFileHandleLike>;
  showOpenFilePicker?: (o: object) => Promise<FileSystemFileHandleLike[]>;
};
const FILE_TYPES = [{ description: 'Rastrum score', accept: { 'application/json': ['.rstr'] } }];

async function save(as = false) {
  const blob = new Blob([JSON.stringify(score, null, 1)], { type: 'application/json' });
  const w = window as PickerWindow;
  const name = `${(score.title || 'Untitled').replace(/[\\/:*?"<>|]+/g, '').trim() || 'Untitled'}.rstr`;
  if (w.showSaveFilePicker) {
    try {
      if (!fileHandle || as) fileHandle = await w.showSaveFilePicker({ suggestedName: name, types: FILE_TYPES });
      const out = await fileHandle.createWritable();
      await out.write(blob);
      await out.close();
      setHint(`Saved ${fileHandle.name}`);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') setHint(`Couldn't save: ${(err as Error).message}`);
    }
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function open() {
  const w = window as PickerWindow;
  if (w.showOpenFilePicker) {
    try {
      const [h] = await w.showOpenFilePicker({ types: FILE_TYPES });
      await openText(await (await h.getFile()).text(), h);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') setHint(`Couldn't open: ${(err as Error).message}`);
    }
    return;
  }
  $<HTMLInputElement>('open-file').click();
}

$<HTMLInputElement>('open-file').onchange = async (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f) await openText(await f.text(), null);
  (e.target as HTMLInputElement).value = '';
};

async function openText(text: string, handle: FileSystemFileHandleLike | null) {
  let s: Score;
  try {
    s = JSON.parse(text);
  } catch {
    setHint("That file isn't a Rastrum score.");
    return;
  }
  if (!validScore(s)) {
    setHint("That file isn't a Rastrum score (or it's from a newer version).");
    return;
  }
  history.push(score);
  score = s;
  fileHandle = handle;
  selection = null;
  cursor = null;
  inputMode = false;
  autosave();
  render();
  sheetScroll.scrollTop = 0;
}

// ---------- Rendering ----------

/** Where a chord note sits among the chord's heads from the bottom up, as they're drawn. */
function headRank(e: Event, index: number): number {
  const kit = isKit(selection);
  const d = selection ? displayFor(score, selection.part, concert, selection.measure) : null;
  const pos = e.notes.map((n) => diatonic(kit ? KIT_SOUNDS.find((k) => k.key === n.sound)?.pos ?? n.pitch : d ? toDisplay(n.pitch, d) : n.pitch));
  return e.notes.map((_, i) => i).sort((a, b) => pos[a] - pos[b]).indexOf(index);
}

function render() {
  selection = snap(selection);
  if (inputMode && cursor && cursor.measure >= score.measures) appendMeasures(score, 1);
  const layout: Layout = printing ? 'page' : prefs.layout;
  scoreView.classList.toggle('scroll', layout === 'scroll');
  scoreView.classList.toggle('dark', !prefs.paper && !printing);
  applyZoom();
  // Measure after the layout class is set: the scrolling layout makes the sheet as wide as the music.
  const width = Math.round($('sheet').clientWidth - 2 * 36);
  systems = view.render(score, printing ? 1100 : width, concert, layout);
  const r = rangeBounds();
  if (!r) range = null;
  let hl: HighlightRange | null = null;
  if (r) {
    const a = locAt(score, 0, 0, r.start);
    const b = locAt(score, 0, 0, r.end);
    hl = { staves: r.staves, from: [a.measure, a.tick], to: [b.measure, b.tick] };
  }
  const sel = selectedEvent();
  if (headSel && (r || !selection || !sel || headSel.at !== locKey(selection) || headSel.index >= sel.notes.length || sel.notes.length < 2)) headSel = null;
  view.highlight(selection, inputMode ? cursor : null, hl, headSel && sel ? headRank(sel, headSel.index) : null);
  if (!score.parts.length) {
    systemsEl.innerHTML = '<p class="empty-score">No instruments yet. Use <b>Instruments</b> to add some.</p>';
  }
  renderHeader();
  renderToolbar();
  renderStatus();
}

function renderHeader() {
  const title = $('score-title');
  const composer = $('score-composer');
  if (document.activeElement !== title) title.textContent = score.title;
  if (document.activeElement !== composer) composer.textContent = score.composer;
  composer.dataset.placeholder = 'Composer';
  title.dataset.placeholder = 'Title';
  $('score-tempo-mark').innerHTML = `<span class="smufl">\uECA5</span> = ${score.tempo}`;
  if (document.activeElement !== $('tempo')) $<HTMLInputElement>('tempo').value = String(score.tempo);
  document.title = `${score.title || 'Untitled'} · Rastrum`;
}

function renderToolbar() {
  const tb = $('toolbar');
  tb.querySelector('.input-toggle')!.classList.toggle('active', inputMode);
  const e = selectedEvent();
  const shownDur = !inputMode && e ? e.dur : duration;
  const shownDots = !inputMode && e ? e.dots : dots;
  tb.querySelectorAll<HTMLButtonElement>('[data-dur]').forEach((b) => b.classList.toggle('active', b.dataset.dur === shownDur));
  tb.querySelector('[data-cmd="dot"]')!.classList.toggle('active', shownDots > 0);
  tb.querySelector('[data-cmd="rest"]')!.classList.toggle('active', !inputMode && !!e?.rest);
  tb.querySelector('[data-cmd="tie"]')!.classList.toggle('active', !!e && !e.rest && e.notes.every((n) => n.tie));
  tb.querySelector('[data-cmd="slur"]')!.classList.toggle('active', inputMode && slurMode);
  tb.querySelector('[data-cmd="cresc"]')!.classList.toggle('active', inputMode && hairpinMode === 'cresc');
  tb.querySelector('[data-cmd="dim"]')!.classList.toggle('active', inputMode && hairpinMode === 'dim');
  tb.querySelector('[data-cmd="arpeggio"]')!.classList.toggle('active', !!e?.arpeggio);
  tb.querySelector('[data-cmd="pedal"]')!.classList.toggle('active', inputMode ? pedalMode : !!e?.pedal);
  tb.querySelectorAll<HTMLButtonElement>('[data-art]').forEach((b) =>
    b.classList.toggle('active', !!e?.articulations?.includes(b.dataset.art as Articulation)));
  tb.querySelectorAll<HTMLButtonElement>('[data-dyn]').forEach((b) => b.classList.toggle('active', e?.dynamic === b.dataset.dyn));
  tb.querySelectorAll<HTMLButtonElement>('[data-tech]').forEach((b) => b.classList.toggle('active', e?.technique === b.dataset.tech));
  $('technique-label').textContent = e?.technique ?? 'Technique';
  $('technique-btn').classList.toggle('active', !!e?.technique);
  const kit = isKit(inputMode ? cursor : selection);
  $('kit-picker').hidden = !kit;
  if (kit) {
    const shownKit = !inputMode && e && !e.rest ? e.notes[0]?.sound ?? kitKey : kitKey;
    $<HTMLSelectElement>('kit-sound').value = String(shownKit);
    refreshSelect($<HTMLSelectElement>('kit-sound'));
  }
}

const DUR_NAMES: Record<DurationValue, string> = { w: 'Whole', h: 'Half', q: 'Quarter', '8': 'Eighth', '16': '16th', '32': '32nd' };

function renderStatus() {
  const info = $('sel-info');
  const l = selection;
  const r = rangeBounds();
  if (r) {
    const notes = rangeNotes(r).length;
    info.textContent = `Selected: ${describe(r)} · ${notes} note${notes === 1 ? '' : 's'}`;
  } else if (!l) {
    info.textContent = score.parts.length ? `${score.parts.length} instruments · ${score.measures} bars` : '';
  } else {
    const part = score.parts[l.part];
    const def = instrumentById(part.instrument);
    const name = part.name ?? def.name;
    const beatTicks = 1920 / timeSigAt(score, l.measure)[1];
    const beat = Math.floor(l.tick / beatTicks) + 1;
    const e = selectedEvent();
    let what = '';
    if (e) {
      const len = `${e.dots ? 'Dotted ' : ''}${e.tuplet ? 'triplet ' : ''}${e.fullBar ? 'Whole-bar' : DUR_NAMES[e.dur].toLowerCase()}`;
      if (e.rest) what = `${len[0].toUpperCase()}${len.slice(1)} rest`;
      else if (def.kit) what = `${len[0].toUpperCase()}${len.slice(1)} · ${e.notes.map((n) => kitSound(n.sound).name).join(' + ')}`;
      else {
        const d = displayFor(score, l.part, concert, l.measure);
        const written = e.notes.map((n) => pitchName(toDisplay(n.pitch, d))).join(' ');
        const sounding = e.notes.map((n) => pitchName(n.pitch)).join(' ');
        what = `${len[0].toUpperCase()}${len.slice(1)} · ${written}${d.shift.semitones && !concert ? ` (sounds ${sounding})` : ''}`;
        if (e.notes.some((n) => outOfRange(l.part, n.pitch))) what += ' · out of range';
      }
    }
    info.textContent = `${name}${part.staves.length > 1 ? (l.staff === 0 ? ' (upper)' : ' (lower)') : ''} · Bar ${l.measure + 1}, beat ${beat}${what ? ` · ${what}` : ''}`;
  }
  if (!hintLocked) {
    $('hint').innerHTML = inputMode
      ? '<kbd>A</kbd>–<kbd>G</kbd> notes · <kbd>Shift</kbd>+letter adds to chord (then <kbd>Ctrl</kbd>+<kbd>↑</kbd><kbd>↓</kbd> moves just it) · <kbd>Alt</kbd>(+<kbd>Ctrl</kbd>)+letter below (above) · <kbd>Alt</kbd>+<kbd>Shift</kbd>(+<kbd>Ctrl</kbd>)+letter adds below (above) in chord · <kbd>2</kbd>–<kbd>7</kbd> length · <kbd>.</kbd> dot · <kbd>0</kbd> rest · <kbd>T</kbd> tie · <kbd>S</kbd> slur · <kbd>P</kbd> pedal · <kbd>R</kbd> roll chord · <kbd>↑</kbd><kbd>↓</kbd> pitch · <kbd>Ctrl</kbd>+<kbd>↑</kbd><kbd>↓</kbd> octave · <kbd>Esc</kbd> done'
      : r
        ? '<kbd>↑</kbd><kbd>↓</kbd> transpose · <kbd>Ctrl</kbd>+<kbd>↑</kbd><kbd>↓</kbd> octave · <kbd>Ctrl</kbd>+<kbd>C</kbd> <kbd>X</kbd> <kbd>V</kbd> copy, cut, paste · <kbd>Q</kbd> <kbd>W</kbd> halve, double · <kbd>Del</kbd> clear · <kbd>Esc</kbd> deselect'
        : '<kbd>N</kbd> to write notes · click to select · <kbd>Shift</kbd>+click or <kbd>Shift</kbd>+arrows select more · <kbd>Space</kbd> plays from the selection';
  }
}

let hintLocked = false;
let hintTimer = 0;
function setHint(text: string) {
  clearTimeout(hintTimer);
  if (!text) {
    hintLocked = false;
    renderStatus();
    return;
  }
  hintLocked = true;
  $('hint').textContent = text;
  hintTimer = window.setTimeout(() => {
    hintLocked = false;
    renderStatus();
  }, 4000);
}

/** Scroll so the selection (or input cursor) is on screen. */
function ensureVisible() {
  const l = inputMode ? cursor ?? selection : selection;
  if (!l) return;
  const sys = systems.find((s) => l.measure >= s.firstMeasure && l.measure <= s.lastMeasure);
  const hit = sys?.staffs.find((h) => h.part === l.part && h.staff === l.staff && h.measure === l.measure);
  if (!sys || !hit) return;
  const r = sys.svg.getBoundingClientRect();
  const scale = r.width / Number(sys.svg.getAttribute('viewBox')!.split(' ')[2]);
  const y = r.top + hit.topLineY * scale;
  const view = sheetScroll.getBoundingClientRect();
  if (y < view.top + 60) sheetScroll.scrollBy({ top: y - view.top - 120 });
  else if (y > view.bottom - 100) sheetScroll.scrollBy({ top: y - view.bottom + 200 });
  if (prefs.layout === 'scroll') {
    const ev = hit.events.find((e) => e.tick === l.tick);
    const x = r.left + (ev ? ev.x : hit.x0) * scale;
    const leftEdge = view.left + scorePanelWidth();
    if (x < leftEdge + 40) sheetScroll.scrollBy({ left: x - leftEdge - 160 });
    else if (x > view.right - 80) sheetScroll.scrollBy({ left: x - view.right + 320 });
  }
}

/** How much of the left edge the pinned names-and-clefs panel covers. */
const scorePanelWidth = () => (prefs.layout === 'scroll' ? view.panelWidth * zoomLevel() : 0);

// ---------- Mouse ----------

// ---------- Zoom ----------

const ZOOM_MIN = 0.4;
const ZOOM_MAX = 3;
const zoomLevel = () => prefs.zoom ?? 1;
function applyZoom() {
  const sheet = $('sheet');
  sheet.style.zoom = String(zoomLevel());
  // A page keeps its shape when zoomed (it grows, rather than fitting fewer bars on a line).
  const pages = printing || prefs.layout === 'page';
  sheet.style.width = pages && zoomLevel() !== 1 ? `${Math.min(1180, sheetScroll.clientWidth - 48)}px` : '';
}

/** Zoom the music, keeping the point under the mouse (or the middle of the view) where it is. */
function setZoom(z: number, at?: { x: number; y: number }) {
  const old = zoomLevel();
  z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(z * 100) / 100));
  if (Math.abs(z - old) < 0.001) return;
  const box = sheetScroll.getBoundingClientRect();
  const px = at ? at.x - box.left : box.width / 2;
  const py = at ? at.y - box.top : box.height / 2;
  const cx = sheetScroll.scrollLeft + px;
  const cy = sheetScroll.scrollTop + py;
  prefs.zoom = z === 1 ? undefined : z;
  applyZoom();
  sheetScroll.scrollLeft = (cx * z) / old - px;
  sheetScroll.scrollTop = (cy * z) / old - py;
  savePrefs();
  if (prefs.layout === 'scroll') view.scrolledTo(sheetScroll.scrollLeft / z);
  setHint(`Zoom ${Math.round(z * 100)}% · Ctrl+0 resets`);
}
applyZoom();

// In the scrolling layout the wheel moves along the music, unless the score is taller than the window.
sheetScroll.addEventListener('wheel', (ev) => {
  if (ev.ctrlKey || ev.metaKey) {
    // Ctrl+wheel (and pinching a trackpad) zooms the music, not the whole page.
    ev.preventDefault();
    const unit = ev.deltaMode === 1 ? 33 : ev.deltaMode === 2 ? 400 : 1;
    setZoom(zoomLevel() * Math.exp((-ev.deltaY * unit) / 1000), { x: ev.clientX, y: ev.clientY });
    return;
  }
  if (prefs.layout !== 'scroll' || ev.shiftKey || ev.ctrlKey || Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) return;
  if (sheetScroll.scrollHeight > sheetScroll.clientHeight + 2) return;
  sheetScroll.scrollLeft += ev.deltaY;
  ev.preventDefault();
}, { passive: false });

// When a narrow window wraps the toolbar, a group that starts a row has no divider before it.
const toolbarEl = $('toolbar');
new ResizeObserver(() => {
  let top = -1;
  for (const g of toolbarEl.querySelectorAll<HTMLElement>(':scope > .tool-group')) {
    if (!g.offsetWidth) continue;
    g.classList.toggle('row-start', top >= 0 && g.offsetTop > top + 4);
    top = g.offsetTop;
  }
}).observe(toolbarEl);

// At the far left the pinned panel is part of the printed system; once scrolled, it gets a soft edge.
sheetScroll.addEventListener('scroll', () => {
  scoreView.classList.toggle('scrolled', sheetScroll.scrollLeft > 2);
  if (prefs.layout === 'scroll') view.scrolledTo(sheetScroll.scrollLeft / zoomLevel());
}, { passive: true });

// Printing always uses pages, on paper.
window.addEventListener('beforeprint', () => {
  printing = true;
  render();
});
window.addEventListener('afterprint', () => {
  printing = false;
  render();
});
document.addEventListener('fullscreenchange', () => {
  renderToolbar();
  window.dispatchEvent(new Event('resize'));
});

systemsEl.addEventListener('pointerdown', (ev) => {
  // Clicking the music ends any title editing, so keys go to the score.
  window.getSelection()?.removeAllRanges();
  const active = document.activeElement as HTMLElement | null;
  if (active?.isContentEditable) active.blur();
  const div = (ev.target as Element).closest('.system');
  const sys = systems.find((s) => s.div === div);
  const svg = sys?.svg;
  if (!svg || !sys) {
    selection = null;
    range = null;
    render();
    return;
  }
  const r = svg.getBoundingClientRect();
  const scale = Number(svg.getAttribute('viewBox')!.split(' ')[2]) / r.width;
  const x = (ev.clientX - r.left) * scale;
  const y = (ev.clientY - r.top) * scale;
  const found = hitTest(sys, x, y);
  if (!found) {
    selection = null;
    range = null;
    if (inputMode) cursor = null;
    render();
    return;
  }
  const { hit, event } = found;
  const loc: Loc = { part: hit.part, staff: hit.staff, measure: hit.measure, tick: event.tick };
  if (inputMode) {
    // Place a note where you clicked.
    cursor = loc;
    selection = loc;
    if (hit.display.def.kit) {
      const shown = pitchAtY(hit, y);
      const k = KIT_SOUNDS.find((s) => diatonic(s.pos) === diatonic(shown));
      if (k) kitKey = k.key;
      writeAt([kitHead(kitKey)]);
    } else {
      const shown = pitchAtY(hit, y);
      shown.alter = keyAlter(hit.display.keyFifths, shown.step);
      writeAt([{ pitch: fromDisplay(shown, hit.display) }]);
    }
    return;
  }
  if (ev.shiftKey && selection) return extendTo(loc);
  if (ev.ctrlKey || ev.metaKey) return selectBar(loc);
  range = null;
  selection = loc;
  headSel = null;
  const e = eventAt(score, loc)?.event;
  if (e && !e.rest && e.notes.length > 1) {
    // On a chord, the note clicked is chosen on its own (anywhere else on it, like its stem, chooses the whole chord).
    const shown = diatonic(pitchAtY(hit, y));
    const pos = e.notes.map((n) => diatonic(hit.display.def.kit ? KIT_SOUNDS.find((k) => k.key === n.sound)?.pos ?? n.pitch : toDisplay(n.pitch, hit.display)));
    const near = pos.map((p) => Math.abs(p - shown));
    const best = near.indexOf(Math.min(...near));
    if (near[best] <= 1) headSel = { at: locKey(loc), index: best };
  }
  render();
  preview();
});

// ---------- Keyboard ----------

const DUR_KEYS: Record<string, DurationValue> = { '2': '32', '3': '16', '4': '8', '5': 'q', '6': 'h', '7': 'w' };

window.addEventListener('keydown', (e) => {
  if (document.body.dataset.view !== 'score' || menuIsOpen()) return;
  const t = e.target as HTMLElement;
  if (t instanceof Element && t.closest('input, select, textarea, [contenteditable="true"], dialog')) return;
  const ctrl = e.ctrlKey || e.metaKey;
  const k = e.key;

  // Alt+letter writes the note below the one before, Alt+Ctrl+letter the one above;
  // Alt+Shift+letter adds the note below to the chord, Alt+Ctrl+Shift+letter the one above
  // (below or above the chord note selected on its own, or else the chord's lowest or highest).
  if (e.altKey && /^Key[A-G]$/.test(e.code)) {
    const step = e.code.slice(3) as Step;
    if (e.shiftKey) letter(step, ctrl ? 'above' : 'below');
    else letter(step, false, ctrl ? 1 : -1);
    e.preventDefault();
    return;
  }

  if (ctrl) {
    const lower = k.toLowerCase();
    if (lower === 'z' && !e.shiftKey) undo();
    else if (lower === 'y' || (lower === 'z' && e.shiftKey)) redo();
    else if (lower === 's') void save(e.shiftKey);
    else if (lower === 'o') void open();
    else if (lower === 'p') window.print();
    else if (lower === 'b') commit(() => appendMeasures(score, 1));
    else if (lower === 'k') openBarDialog();
    else if (k === '=' || k === '+') setZoom(zoomLevel() * 1.2);
    else if (k === '-' || k === '_') setZoom(zoomLevel() / 1.2);
    else if (k === '0') setZoom(1);
    else if (lower === 'c' && !e.shiftKey) copyCmd(false);
    else if (lower === 'x') copyCmd(true);
    else if (lower === 'v') pasteCmd();
    else if (lower === 'a') selectAll();
    else if (e.shiftKey && !inputMode && k === 'ArrowRight') extendBy(1, true);
    else if (e.shiftKey && !inputMode && k === 'ArrowLeft') extendBy(-1, true);
    else if (e.code === 'Digit3' || k === '3') tripletCmd();
    else if (k === 'Delete' && selection) {
      const m = selection.measure;
      commit(() => deleteMeasure(score, m));
    } else if (k === 'ArrowUp') transposeSelection(1, true);
    else if (k === 'ArrowDown') transposeSelection(-1, true);
    else return;
    e.preventDefault();
    return;
  }

  if (k === ' ') void play();
  else if (k === 'Escape') {
    if (inputMode) toggleInput(false);
    else if (range) {
      range = null;
      render();
    } else {
      selection = null;
      render();
    }
  } else if (k === 'n' || k === 'N') {
    if (e.shiftKey) artCmd('tenuto');
    else toggleInput();
  } else if (e.shiftKey && (k === 'S' || k === 's')) artCmd('staccato');
  else if (e.shiftKey && (k === 'V' || k === 'v')) artCmd('accent');
  else if (e.shiftKey && (k === 'O' || k === 'o')) artCmd('marcato');
  else if (e.altKey && (e.code === 'Digit3' || k === '3')) tripletCmd();
  else if (/^[a-gA-G]$/.test(k)) letter(k.toUpperCase() as Step, e.shiftKey ? 'top' : false);
  else if (k === 's' && !e.shiftKey) spanCmd('slur');
  else if (k === '<') spanCmd('cresc');
  else if (k === '>') spanCmd('dim');
  else if (k === 'p' || k === 'P') pedalCmd();
  else if (k === 'r' || k === 'R') arpeggioCmd();
  else if (k in DUR_KEYS) setDuration(DUR_KEYS[k]);
  else if (k === '.') toggleDot();
  else if (k === '0') restCmd();
  else if (k === 't' || k === 'T') tieCmd();
  else if (k === 'Delete' || k === 'Backspace') restCmd2();
  else if (k === 'q' || k === 'Q') scaleCmd(0.5);
  else if (k === 'w' || k === 'W') scaleCmd(2);
  else if (e.shiftKey && !inputMode && k === 'ArrowRight') extendBy(1, false);
  else if (e.shiftKey && !inputMode && k === 'ArrowLeft') extendBy(-1, false);
  else if (e.shiftKey && !inputMode && k === 'ArrowUp') extendStaff(-1);
  else if (e.shiftKey && !inputMode && k === 'ArrowDown') extendStaff(1);
  else if (e.altKey && k === 'ArrowRight') moveBar(1);
  else if (e.altKey && k === 'ArrowLeft') moveBar(-1);
  else if (k === 'ArrowRight') moveSelection(1);
  else if (k === 'ArrowLeft') moveSelection(-1);
  else if (k === 'ArrowUp') e.altKey ? moveStaff(-1) : transposeSelection(1, false);
  else if (k === 'ArrowDown') e.altKey ? moveStaff(1) : transposeSelection(-1, false);
  else return;
  e.preventDefault();
});

/** Delete: the selected note becomes a rest (in input mode, the last note written). */
function restCmd2() {
  const r = rangeBounds();
  if (r) return commit(() => r.staves.forEach(([p, st]) => clearRange(score, p, st, r.start, r.end)));
  const e = selectedEvent();
  const chosen = e ? chosenHeads(e) : [];
  if (e && chosen.length === 1 && e.notes.length > 1) {
    headSel = null;
    return commit(() => e.notes.splice(chosen[0], 1));
  }
  if (selection) commit(() => eraseAt(score, selection!));
}

// ---------- Toolbar ----------

const DUR_LABEL: Record<DurationValue, string> = {
  w: 'Whole note|7', h: 'Half note|6', q: 'Quarter note|5', '8': 'Eighth note|4', '16': 'Sixteenth note|3', '32': 'Thirty-second note|2',
};
const DYN_LABEL: Record<Dynamic, string> = {
  ppp: 'Pianississimo (as soft as possible)', pp: 'Pianissimo (very soft)', p: 'Piano (soft)', mp: 'Mezzo-piano (moderately soft)',
  mf: 'Mezzo-forte (moderately loud)', f: 'Forte (loud)', ff: 'Fortissimo (very loud)', fff: 'Fortississimo (as loud as possible)',
  sfz: 'Sforzando (a sudden accent)', fp: 'Forte-piano (loud, then at once soft)',
};
const TECH_LABEL: Record<Technique, string> = {
  'pizz.': 'Pizzicato (plucked)', arco: 'Arco (bowed again)', 'trem.': 'Tremolo', 'ord.': 'Ordinario (normal playing)',
  'con sord.': 'Con sordino (with mute)', 'senza sord.': 'Senza sordino (mute off)',
  'motor on': "Motor on (the vibraphone's shimmer)", 'motor off': 'Motor off',
};
/** The usual playing techniques; the vibraphone's motor is in the menu, under its own heading. */
const TECHNIQUES = ['pizz.', 'arco', 'trem.', 'ord.', 'con sord.', 'senza sord.'] as Technique[];
const VIBRAPHONE_TECHNIQUES = ['motor on', 'motor off'] as Technique[];

const svgIcon = (path: string) => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = path;
  return svg;
};

function toolButton(group: HTMLElement, tip: string, content: string | SVGSVGElement, data: Record<string, string>) {
  const b = document.createElement('button');
  b.dataset.tip = tip;
  b.setAttribute('aria-label', tip.split('|')[0]);
  Object.assign(b.dataset, data);
  if (typeof content === 'string') {
    b.textContent = content;
    b.className = 'text-btn';
  } else {
    b.className = 'icon';
    b.appendChild(content);
  }
  group.appendChild(b);
  return b;
}

function buildToolbar() {
  const glyph: Record<DurationValue, string> = { w: '\uE1D2', h: '\uE1D3', q: '\uE1D5', '8': '\uE1D7', '16': '\uE1D9', '32': '\uE1DB' };
  for (const d of ['w', 'h', 'q', '8', '16', '32'] as DurationValue[]) {
    toolButton($('durations'), DUR_LABEL[d], glyphIcon(glyph[d], 23), { dur: d });
  }
  const notes = $('note-tools');
  toolButton(notes, 'Dot|.', glyphIcon('\uE1E7', 34), { cmd: 'dot' });
  toolButton(notes, 'Rest|0', glyphIcon('\uE4E5', 24), { cmd: 'rest' });
  toolButton(notes, 'Tie|T', svgIcon('<path d="M4 14.5c4.5-5 11.5-5 16 0-4.5-3.4-11.5-3.4-16 0z"/>'), { cmd: 'tie' });
  toolButton(notes, 'Triplet (three in the time of two)|Alt+3', glyphIcon('\uE883', 24), { cmd: 'triplet' });
  toolButton(notes, 'Slur (play smoothly, joined)|S',
    svgIcon('<circle cx="5" cy="17" r="2.1"/><circle cx="19" cy="17" r="2.1"/><path d="M4 12.6C7 5.4 17 5.4 20 12.6 16.6 7.4 7.4 7.4 4 12.6z"/>'), { cmd: 'slur' });
  const acc = $('accidentals');
  toolButton(acc, 'Flat|↓', glyphIcon('\uE260', 24), { cmd: 'flat' });
  toolButton(acc, 'Natural', glyphIcon('\uE261', 24), { cmd: 'natural' });
  toolButton(acc, 'Sharp|↑', glyphIcon('\uE262', 24), { cmd: 'sharp' });
  const arts = $('articulations-bar');
  toolButton(arts, 'Staccato (short)|Shift+S', glyphIcon('\uE4A2', 38), { art: 'staccato' });
  toolButton(arts, 'Tenuto (held full length)|Shift+N', glyphIcon('\uE4A4', 32), { art: 'tenuto' });
  toolButton(arts, 'Accent|Shift+V', glyphIcon('\uE4A0', 28), { art: 'accent' });
  toolButton(arts, 'Marcato (strong accent)|Shift+O', glyphIcon('\uE4AC', 28), { art: 'marcato' });
  toolButton(arts, 'Rolled chord (arpeggio)|R', glyphIcon('\uE63C', 30), { cmd: 'arpeggio' });
  for (const d of ['pp', 'p', 'mp', 'mf', 'f', 'ff', 'sfz', 'fp'] as Dynamic[]) {
    toolButton($('dynamics-bar'), DYN_LABEL[d], glyphIcon(dynamicGlyphs(d), 25), { dyn: d });
  }
  const hairpin = (open: boolean) => svgIcon(open
    ? '<path d="M3 12 21 6.2v1.8L6.6 12 21 16v1.8z"/>'
    : '<path d="M21 12 3 6.2v1.8L17.4 12 3 16v1.8z"/>');
  toolButton($('dynamics-bar'), 'Crescendo (getting louder)|<', hairpin(true), { cmd: 'cresc' });
  toolButton($('dynamics-bar'), 'Diminuendo (getting softer)|>', hairpin(false), { cmd: 'dim' });
  for (const t of TECHNIQUES) toolButton($('techniques'), TECH_LABEL[t], t, { tech: t }).classList.add('tech');
  toolButton($('techniques'), "Vibraphone motor (on or off)", 'motor', { cmd: 'motor' }).classList.add('tech');
  toolButton($('techniques'), 'Sustain pedal (piano, celesta, vibraphone)|P', glyphIcon('\uE650', 25), { cmd: 'pedal' });

  const techItem = (t: Technique, e: Event | null) => ({
    label: `${t}  ·  ${TECH_LABEL[t].replace(/ \(.*\)/, '')}`,
    checked: e?.technique === t,
    action: () => markCmd((ev) => setTechnique(ev, t), false),
  });
  $('technique-btn').addEventListener('click', () => {
    const e = selectedEvent();
    openMenu($('technique-btn'), [
      ...TECHNIQUES.map((t) => techItem(t, e)),
      { heading: 'Vibraphone' },
      ...VIBRAPHONE_TECHNIQUES.map((t) => techItem(t, e)),
    ]);
  });
  $('menu-btn').addEventListener('click', openMainMenu);

  const kitSel = $<HTMLSelectElement>('kit-sound');
  for (const k of KIT_SOUNDS) kitSel.add(new Option(k.name, String(k.key)));
  enhanceSelect(kitSel).dataset.tip = 'Percussion sound|↑ ↓';
  kitSel.onchange = () => {
    kitKey = Number(kitSel.value);
    const e = selectedEvent();
    if (!inputMode && e && !e.rest && isKit(selection)) {
      commit(() => {
        e.notes = [kitHead(kitKey)];
      });
      preview();
    }
  };

  $('toolbar').addEventListener('click', (ev) => {
    const b = (ev.target as HTMLElement).closest('button');
    if (!b || b.closest('.vselect') || b.id === 'menu-btn' || b.id === 'technique-btn') return;
    b.blur();
    if (b.dataset.dur) return setDuration(b.dataset.dur as DurationValue);
    if (b.dataset.art) return artCmd(b.dataset.art as Articulation);
    if (b.dataset.dyn) return markCmd((e) => setDynamic(e, b.dataset.dyn as Dynamic), false);
    if (b.dataset.tech) return markCmd((e) => setTechnique(e, b.dataset.tech as Technique), false);
    runCmd(b.dataset.cmd);
  });
  $('sheet').querySelector('.add-measures')!.addEventListener('click', () => commit(() => appendMeasures(score, 4)));
  void fitAllGlyphs();
}

function openMainMenu() {
  openMenu($('menu-btn'), [
    { label: 'New score…', action: () => runCmd('new') },
    { label: 'Open…', shortcut: 'Ctrl+O', action: () => runCmd('open') },
    { label: 'Save', shortcut: 'Ctrl+S', action: () => runCmd('save') },
    { label: 'Save as…', shortcut: 'Ctrl+Shift+S', action: () => void save(true) },
    { label: 'Print…', shortcut: 'Ctrl+P', action: () => runCmd('print') },
    { divider: true },
    { label: 'Undo', shortcut: 'Ctrl+Z', disabled: !history.canUndo, action: () => runCmd('undo') },
    { label: 'Redo', shortcut: 'Ctrl+Y', disabled: !history.canRedo, action: () => runCmd('redo') },
    { label: 'Cut', shortcut: 'Ctrl+X', disabled: !selection, action: () => copyCmd(true) },
    { label: 'Copy', shortcut: 'Ctrl+C', disabled: !selection, action: () => copyCmd(false) },
    { label: 'Paste', shortcut: 'Ctrl+V', disabled: !selection || !localStorage.getItem(CLIP_KEY), action: () => pasteCmd() },
    { label: 'Select all', shortcut: 'Ctrl+A', disabled: !score.parts.length, action: () => selectAll() },
    { label: 'Halve note values', shortcut: 'Q', disabled: !selection, action: () => scaleCmd(0.5) },
    { label: 'Double note values', shortcut: 'W', disabled: !selection, action: () => scaleCmd(2) },
    { divider: true },
    { label: 'Instruments…', action: () => runCmd('instruments') },
    { label: `Key, time and tempo at bar ${(selection?.measure ?? 0) + 1}…`, shortcut: 'Ctrl+K', action: () => openBarDialog() },
    { label: 'Add 4 bars', shortcut: 'Ctrl+B adds 1', action: () => commit(() => appendMeasures(score, 4)) },
    {
      label: 'Delete selected bar', shortcut: 'Ctrl+Del', disabled: !selection || score.measures <= 1,
      action: () => { const m = selection!.measure; commit(() => deleteMeasure(score, m)); },
    },
    { divider: true },
    { label: 'Page view', checked: prefs.layout === 'page', action: () => runCmd('layout') },
    { label: 'Dark background', checked: !prefs.paper, action: () => runCmd('paper') },
    { label: 'Concert pitch', checked: concert, action: () => runCmd('concert') },
    { label: 'Fullscreen', checked: !!document.fullscreenElement, action: () => runCmd('fullscreen') },
  ], { minWidth: 260 });
}

function runCmd(cmd: string | undefined) {
  switch (cmd) {
    case 'new': return openNewDialog();
    case 'open': return void open();
    case 'save': return void save();
    case 'print': return window.print();
    case 'undo': return undo();
    case 'redo': return redo();
    case 'input': return toggleInput();
    case 'dot': return toggleDot();
    case 'rest': return restCmd();
    case 'tie': return tieCmd();
    case 'slur': return spanCmd('slur');
    case 'triplet': return tripletCmd();
    case 'cresc': return spanCmd('cresc');
    case 'dim': return spanCmd('dim');
    case 'pedal': return pedalCmd();
    case 'arpeggio': return arpeggioCmd();
    case 'motor': {
      const e = selectedEvent();
      openMenu(document.querySelector<HTMLElement>('[data-cmd="motor"]')!, VIBRAPHONE_TECHNIQUES.map((t) => ({
        label: TECH_LABEL[t], checked: e?.technique === t, action: () => markCmd((ev) => setTechnique(ev, t), false),
      })));
      return;
    }
    case 'flat': return setAccidental(-1);
    case 'natural': return setAccidental(0);
    case 'sharp': return setAccidental(1);
    case 'concert':
      concert = !concert;
      prefs.concert = concert;
      savePrefs();
      return render();
    case 'layout':
      prefs.layout = prefs.layout === 'scroll' ? 'page' : 'scroll';
      savePrefs();
      render();
      return ensureVisible();
    case 'paper':
      prefs.paper = !prefs.paper;
      savePrefs();
      return render();
    case 'fullscreen':
      if (document.fullscreenElement) void document.exitFullscreen();
      else void scoreView.requestFullscreen?.();
      return;
    case 'instruments': return openPartsDialog();
    case 'play': return void play();
  }
}

// Title, composer and tempo.
for (const [id, field] of [['score-title', 'title'], ['score-composer', 'composer']] as const) {
  const el = $(id);
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      el.blur();
    }
  });
  el.addEventListener('blur', () => {
    const text = (el.textContent ?? '').trim();
    if (text !== score[field]) commit(() => { score[field] = text; });
  });
}
$<HTMLInputElement>('tempo').addEventListener('change', (e) => {
  const v = Math.max(20, Math.min(300, Math.round(Number((e.target as HTMLInputElement).value) || score.tempo)));
  commit(() => { score.tempo = v; });
});

// ---------- New score ----------

function openNewDialog() {
  const dlg = $<HTMLDialogElement>('new-dialog');
  const form = $<HTMLFormElement>('new-form');
  const tpl = $<HTMLSelectElement>('f-template');
  const key = $<HTMLSelectElement>('f-key');
  if (!tpl.options.length) {
    for (const t of TEMPLATES) tpl.add(new Option(t.name, t.id));
    for (let f = -7; f <= 7; f++) {
      const sig = f === 0 ? 'no sharps or flats' : `${Math.abs(f)} ${f > 0 ? 'sharp' : 'flat'}${Math.abs(f) > 1 ? 's' : ''}`;
      key.add(new Option(`${pretty(KEY_NAMES[f])} major / ${pretty(MINOR_NAMES[f])} minor (${sig})`, String(f)));
    }
    key.value = '0';
    for (const sel of form.querySelectorAll('select')) enhanceSelect(sel);
    form.querySelector('[data-close]')!.addEventListener('click', () => dlg.close('cancel'));
  }
  for (const sel of form.querySelectorAll('select')) refreshSelect(sel);
  dlg.returnValue = '';
  dlg.showModal();
  dlg.onclose = () => {
    if (dlg.returnValue !== 'create') return;
    const fd = new FormData(form);
    const [num, den] = String(fd.get('time')).split('/').map(Number);
    const fresh = createScore({
      title: String(fd.get('title') || 'Untitled'),
      composer: String(fd.get('composer') || ''),
      template: String(fd.get('template')),
      keyFifths: Number(fd.get('key')),
      timeSig: [num, den],
      tempo: Math.max(20, Math.min(300, Number(fd.get('tempo')) || 96)),
      measures: Math.max(1, Math.min(999, Number(fd.get('measures')) || 32)),
    });
    commit(() => {
      score = fresh;
      selection = null;
      cursor = null;
      fileHandle = null;
    });
    sheetScroll.scrollTo({ top: 0, left: 0 });
    setHint('New score: click a bar, then press N (or the pencil) to start writing. Ctrl+Z brings back the old one.');
  };
}

const pretty = (k: string) => k.replace('#', '♯').replace(/b$/, '♭');

// ---------- Key, time and tempo at a bar ----------

const TIME_SIGS = ['4/4', '3/4', '2/4', '2/2', '6/8', '9/8', '12/8', '3/8', '5/4', '6/4', '7/8', '5/8'];

function keyLabel(f: number) {
  const sig = f === 0 ? 'no sharps or flats' : `${Math.abs(f)} ${f > 0 ? 'sharp' : 'flat'}${Math.abs(f) > 1 ? 's' : ''}`;
  return `${pretty(KEY_NAMES[f])} major / ${pretty(MINOR_NAMES[f])} minor (${sig})`;
}

function openBarDialog() {
  const r = rangeBounds();
  const m = r ? rangeStart(r).measure : selection?.measure ?? 0;
  const dlg = $<HTMLDialogElement>('bar-dialog');
  const key = $<HTMLSelectElement>('b-key');
  const time = $<HTMLSelectElement>('b-time');
  const tempo = $<HTMLInputElement>('b-tempo');
  if (!key.options.length) {
    for (let f = -7; f <= 7; f++) key.add(new Option(keyLabel(f), String(f)));
    for (const t of TIME_SIGS) time.add(new Option(t, t));
    enhanceSelect(key);
    enhanceSelect(time);
    dlg.querySelector('[data-close]')!.addEventListener('click', () => dlg.close('cancel'));
  }
  const ts = timeSigAt(score, m).join('/');
  if (![...time.options].some((o) => o.value === ts)) time.add(new Option(ts, ts));
  key.value = String(keyAt(score, m));
  time.value = ts;
  tempo.value = String(tempoAt(score, m));
  refreshSelect(key);
  refreshSelect(time);
  $('bar-dialog-title').textContent = m === 0 ? 'Bar 1: the start' : `From bar ${m + 1}`;
  $('bar-dialog-note').textContent = m === 0
    ? 'The key, time signature and tempo the piece starts in.'
    : `Changes start at bar ${m + 1} and last until the next change. Set a value back to what it is in bar ${m} to remove the change. A new time signature re-bars the music up to the next one.`;
  dlg.returnValue = '';
  dlg.showModal();
  dlg.onclose = () => {
    if (dlg.returnValue !== 'apply') return;
    const [num, den] = time.value.split('/').map(Number);
    const fifths = Number(key.value);
    const bpm = Math.max(20, Math.min(300, Math.round(Number(tempo.value) || tempoAt(score, m))));
    let lost = 0;
    commit(() => {
      setKey(score, m, fifths);
      setTempo(score, m, bpm);
      if (time.value !== ts) lost = setTimeSignature(score, m, [num, den]);
      selection = snap(selection);
      cursor = inputMode ? snap(cursor) : null;
    });
    if (lost) {
      setHint(`${lost} triplet${lost > 1 ? 's' : ''} would have crossed the new barlines, so ${lost > 1 ? 'they were' : 'it was'} replaced by rests. Ctrl+Z brings ${lost > 1 ? 'them' : 'it'} back.`);
    }
  };
}

// ---------- Instruments ----------

const REMOVE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zm2.46-7.12 1.41-1.41L12 12.59l2.12-2.12 1.41 1.41L13.41 14l2.12 2.12-1.41 1.41L12 15.41l-2.12 2.12-1.41-1.41L10.59 14l-2.13-2.12zM15.5 4l-1-1h-5l-1 1H5v2h14V4z"/></svg>';

function openPartsDialog() {
  const dlg = $<HTMLDialogElement>('parts-dialog');
  const select = $<HTMLSelectElement>('add-part-select');
  if (!select.options.length) {
    const families = new Map<string, HTMLOptGroupElement>();
    for (const i of INSTRUMENTS) {
      let g = families.get(i.family);
      if (!g) {
        g = document.createElement('optgroup');
        g.label = i.family[0].toUpperCase() + i.family.slice(1);
        families.set(i.family, g);
        select.appendChild(g);
      }
      g.appendChild(new Option(i.name, i.id));
    }
    select.value = 'flute';
    enhanceSelect(select);
  }
  const list = $('parts-list');
  const draw = () => {
    list.replaceChildren();
    score.parts.forEach((p, i) => {
      const def = instrumentById(p.instrument);
      const li = document.createElement('li');
      const field = document.createElement('div');
      field.className = 'field bare';
      const name = document.createElement('input');
      name.value = p.name ?? def.name;
      name.placeholder = def.name;
      name.setAttribute('aria-label', `Name of ${def.name} in the score`);
      name.onchange = () => commit(() => {
        const v = name.value.trim();
        score.parts[i].name = v && v !== def.name ? v : undefined;
      });
      name.onkeydown = (e) => {
        if (e.key === 'Enter') name.blur();
      };
      field.appendChild(name);
      const kind = document.createElement('span');
      kind.className = 'part-kind';
      kind.textContent = def.name;
      const rm = document.createElement('button');
      rm.className = 'icon-button';
      rm.innerHTML = REMOVE_ICON;
      rm.dataset.tip = `Remove ${p.name ?? def.name}`;
      rm.setAttribute('aria-label', rm.dataset.tip);
      rm.onclick = () => {
        commit(() => {
          score.parts.splice(i, 1);
          selection = null;
          cursor = null;
        });
        draw();
      };
      li.append(field, kind, rm);
      list.appendChild(li);
    });
    if (!score.parts.length) list.innerHTML = '<li class="empty">No instruments yet.</li>';
  };
  draw();
  $('add-part').onclick = () => {
    let at = 0;
    commit(() => {
      at = addPart(score, select.value);
    });
    draw();
    list.children[at]?.scrollIntoView({ block: 'nearest' });
  };
  $('parts-done').onclick = () => dlg.close();
  dlg.showModal();
}

// ---------- Tabs ----------

document.querySelectorAll<HTMLButtonElement>('.tabs button').forEach((b) => {
  b.addEventListener('click', () => {
    const view = b.dataset.view!;
    document.body.dataset.view = view;
    document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('active', x === b));
    $('view-score').hidden = view !== 'score';
    $('view-sounds').hidden = view !== 'sounds';
    if (playing && view !== 'score') playing.stop();
    window.dispatchEvent(new Event('resize'));
    b.blur();
  });
});

let resizeTimer = 0;
let lastWidth = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => {
    const w = $('sheet').clientWidth;
    if (document.body.dataset.view === 'score' && w !== lastWidth) {
      lastWidth = w;
      render();
    }
  }, 120);
});

// ---------- Start ----------

installTooltips();
buildToolbar();
engine.index().then((list) => {
  available = Object.fromEntries(list.map((i) => [i.id, i.articulations]));
  ranges = Object.fromEntries(list.filter((i) => i.range).map((i) => [i.id, i.range!]));
  view.ranges = ranges;
  render();
}).catch(() => {
  // Without the sample index, notes just aren't range-checked.
});
document.fonts.ready.then(() => {
  lastWidth = $('sheet').clientWidth;
  render();
});
// Stems are fitted to the noteheads' real shapes, measured from the music font:
// once it has certainly loaded, redraw anything drawn without it.
void document.fonts.load('30pt Bravura').then(() => {
  view.invalidate();
  render();
});

/** For tests: the live score and a few handles. */
(window as unknown as { rastrum: object }).rastrum = {
  get score() { return score; },
  render,
  ticksOf,
  select(l: Loc) {
    selection = l;
    render();
  },
  timeline: () => buildTimeline(score, available ?? {}, 0),
  get systems() { return systems; },
  hitTest,
};
