import {
  beatTicks, diatonic, emptyMeasure, eventTicks, fromDiatonic, intervalFifths, invert, keyAlter, keyAt, measureTicks,
  restsFor, splitTicks, tempoAt, ticksOf, timeSigAt, transpose, uid, writtenTicks, DURATIONS,
  type Articulation, type BarChange, type DurationValue, type Dynamic, type Event, type Hairpin, type NoteHead, type Part,
  type Pitch, type Score, type Technique, type Tuplet,
} from './model';
import { INSTRUMENTS, TEMPLATES, instrumentById, kitSound, scoreOrder, type InstrumentDef } from './instruments';

/** Where something is: a staff of a part, and a time within a measure. */
export interface Loc {
  part: number;
  staff: number;
  measure: number;
  tick: number;
}

// ---------- Creating scores ----------

export interface NewScoreOptions {
  title: string;
  composer: string;
  template: string;
  keyFifths: number;
  timeSig: [number, number];
  tempo: number;
  measures: number;
}

export function createScore(o: NewScoreOptions): Score {
  const score: Score = {
    version: 1, title: o.title, composer: o.composer, tempo: o.tempo, timeSig: o.timeSig,
    keyFifths: o.keyFifths, measures: o.measures, parts: [],
  };
  const t = TEMPLATES.find((x) => x.id === o.template) ?? TEMPLATES[0];
  for (const p of t.parts) {
    const [id, name] = Array.isArray(p) ? p : [p, undefined];
    score.parts.push(newPart(score, id, name));
  }
  return score;
}

export function newPart(score: Score, instrument: string, name?: string): Part {
  const def = instrumentById(instrument);
  return {
    id: uid(), instrument, name,
    staves: def.clefs.map(() => Array.from({ length: score.measures }, (_, m) => emptyMeasure(score, m))),
  };
}

/** Add an instrument in its place in orchestral score order. */
export function addPart(score: Score, instrument: string): number {
  const part = newPart(score, instrument);
  const order = scoreOrder(instrument);
  let at = score.parts.findIndex((p) => scoreOrder(p.instrument) > order);
  if (at < 0) at = score.parts.length;
  score.parts.splice(at, 0, part);
  return at;
}

export function appendMeasures(score: Score, n = 1) {
  for (let i = 0; i < n; i++) {
    for (const p of score.parts) for (const s of p.staves) s.push(emptyMeasure(score, score.measures));
    score.measures++;
  }
}

/** Store what changes at a bar (an empty change is removed). */
function putChange(score: Score, m: number, c: BarChange) {
  const clean: BarChange = {};
  if (c.timeSig) clean.timeSig = c.timeSig;
  if (c.keyFifths !== undefined) clean.keyFifths = c.keyFifths;
  if (c.tempo !== undefined) clean.tempo = c.tempo;
  const all = { ...(score.changes ?? {}) };
  if (Object.keys(clean).length) all[m] = clean;
  else delete all[m];
  score.changes = Object.keys(all).length ? all : undefined;
}

/** Move bar changes when bars are added or removed: every change at `from` or later moves by `by`. */
function shiftChanges(score: Score, from: number, by: number) {
  if (!score.changes || !by) return;
  const out: Record<number, BarChange> = {};
  for (const [k, c] of Object.entries(score.changes)) {
    const i = Number(k);
    const j = i >= from ? i + by : i;
    if (j <= 0) continue;
    out[j] = { ...(out[j] ?? {}), ...c };
  }
  score.changes = Object.keys(out).length ? out : undefined;
}

export function deleteMeasure(score: Score, m: number) {
  if (score.measures <= 1) return;
  // What changed at the deleted bar still applies to the bar that takes its place.
  const here = m > 0 ? score.changes?.[m] : undefined;
  if (m === 0) {
    const next = score.changes?.[1] ?? {};
    if (next.timeSig) score.timeSig = next.timeSig;
    if (next.keyFifths !== undefined) score.keyFifths = next.keyFifths;
    if (next.tempo !== undefined) score.tempo = next.tempo;
    putChange(score, 1, {});
  }
  for (const p of score.parts) for (const s of p.staves) s.splice(m, 1);
  score.measures--;
  if (here) putChange(score, m, {});
  shiftChanges(score, m + 1, -1);
  if (here && m < score.measures) putChange(score, m, { ...here, ...(score.changes?.[m] ?? {}) });
}

const sameSig = (a?: [number, number], b?: [number, number]) => !!a && !!b && a[0] === b[0] && a[1] === b[1];

/**
 * Change the time signature from bar m up to the next time signature change,
 * re-barring the music in between (as MuseScore does).
 */
export function setTimeSignature(score: Score, m: number, ts: [number, number]): number {
  let lost = 0; // tuplets that would have crossed a new barline
  let end = score.measures;
  for (const k of Object.keys(score.changes ?? {})) {
    const i = Number(k);
    if (i > m && i < end && score.changes![i].timeSig) end = i;
  }
  const oldLen = measureTicks(score, m);
  if (m === 0) score.timeSig = ts;
  else {
    const c = { ...(score.changes?.[m] ?? {}) };
    if (sameSig(ts, timeSigAt(score, m - 1))) delete c.timeSig;
    else c.timeSig = ts;
    putChange(score, m, c);
  }
  // A later change to the same signature is now no change at all.
  if (end < score.measures && sameSig(score.changes?.[end]?.timeSig, ts)) {
    const { timeSig: _, ...rest } = score.changes![end];
    putChange(score, end, rest);
  }
  const newLen = measureTicks(score, m);
  if (oldLen === newLen) return 0;
  const beat = beatTicks(score, m);
  const span = end - m;
  let count = 1;
  const rebarred = score.parts.map((p) =>
    p.staves.map((measures) => {
      // Lay the region's events end to end, then cut it into new bars.
      const flat: { at: number; e: Event }[] = [];
      for (let mi = m; mi < end; mi++) {
        let t = (mi - m) * oldLen;
        for (const e of measures[mi]) {
          flat.push({ at: t, e });
          t += eventTicks(e);
        }
      }
      const out: Event[][] = Array.from({ length: Math.max(1, Math.ceil((span * oldLen) / newLen)) }, () => []);
      for (let fi = 0; fi < flat.length; fi++) {
        const { at, e } = flat[fi];
        if (e.tuplet) {
          // A tuplet moves whole into its new bar; one that would cross the new barline becomes rests.
          let j = fi;
          while (j + 1 < flat.length && flat[j + 1].e.tuplet?.id === e.tuplet.id) j++;
          const end = flat[j].at + eventTicks(flat[j].e);
          const bar = Math.floor(at / newLen);
          if (Math.floor((end - 1) / newLen) === bar) {
            for (let k = fi; k <= j; k++) out[bar].push({ ...flat[k].e, id: uid() });
          } else {
            lost++;
            let pos = at;
            while (pos < end) {
              const b = Math.floor(pos / newLen);
              const take = Math.min(end - pos, (b + 1) * newLen - pos);
              for (const pc of splitTicks(take)) out[b].push({ id: uid(), dur: pc.dur, dots: pc.dots, rest: true, notes: [] });
              pos += take;
            }
          }
          fi = j;
          continue;
        }
        let start = at;
        let left = eventTicks(e);
        while (left > 0) {
          const bar = Math.floor(start / newLen);
          const off = start - bar * newLen;
          const take = Math.min(left, newLen - off);
          const pieces = splitTicks(take);
          pieces.forEach((pc, i) => {
            const last = i === pieces.length - 1 && take === left;
            const first = start === at && i === 0;
            out[bar].push({
              ...e, id: uid(), dur: pc.dur, dots: pc.dots, fullBar: undefined,
              notes: e.notes.map((n) => ({ ...n, tie: last ? n.tie : true })),
              dynamic: first ? e.dynamic : undefined,
              technique: first ? e.technique : undefined,
              slurStart: first ? e.slurStart : undefined,
              slurEnd: first ? e.slurEnd : undefined,
              hairpin: first ? e.hairpin : undefined,
              hairpinEnd: first ? e.hairpinEnd : undefined,
              pedal: first ? e.pedal : undefined,
              pedalEnd: last ? e.pedalEnd : undefined,
            });
          });
          start += take;
          left -= take;
        }
      }
      count = Math.max(count, out.length);
      return out;
    }),
  );
  // Key and tempo changes inside the region stay at the same point in the music.
  const moved: [number, BarChange][] = [];
  for (const [k, c] of Object.entries(score.changes ?? {})) {
    const i = Number(k);
    if (i > m && i < end) {
      moved.push([m + Math.floor(((i - m) * oldLen) / newLen), c]);
      putChange(score, i, {});
    }
  }
  shiftChanges(score, end, count - span);
  for (const [i, c] of moved) if (i > m) putChange(score, i, { ...(score.changes?.[i] ?? {}), ...c });
  score.parts.forEach((p, pi) => {
    p.staves.forEach((measures, si) => {
      const ms = rebarred[pi][si];
      while (ms.length < count) ms.push([]);
      measures.splice(m, span, ...ms.map((evs) => normalize(evs, newLen, beat)));
    });
  });
  score.measures += count - span;
  return lost;
}

/** Change the key from bar m (pitches stay as they are; only how they're spelled in the key changes). */
export function setKey(score: Score, m: number, fifths: number) {
  if (m === 0) {
    score.keyFifths = fifths;
    return;
  }
  const c = { ...(score.changes?.[m] ?? {}) };
  if (fifths === keyAt(score, m - 1)) delete c.keyFifths;
  else c.keyFifths = fifths;
  putChange(score, m, c);
}

/** Change the tempo from bar m. */
export function setTempo(score: Score, m: number, bpm: number) {
  if (m === 0) {
    score.tempo = bpm;
    return;
  }
  const c = { ...(score.changes?.[m] ?? {}) };
  if (bpm === tempoAt(score, m - 1)) delete c.tempo;
  else c.tempo = bpm;
  putChange(score, m, c);
}

// ---------- Finding things ----------

export const staffEvents = (s: Score, l: Pick<Loc, 'part' | 'staff' | 'measure'>) => s.parts[l.part].staves[l.staff][l.measure];

/** The event at (or containing) a tick, with its start. */
export function eventAt(s: Score, l: Loc): { event: Event; index: number; start: number } | null {
  const evs = staffEvents(s, l);
  if (!evs) return null;
  let t = 0;
  for (let i = 0; i < evs.length; i++) {
    const len = eventTicks(evs[i]);
    if (l.tick < t + len) return { event: evs[i], index: i, start: t };
    t += len;
  }
  return null;
}

export function nextLoc(s: Score, l: Loc): Loc | null {
  const here = eventAt(s, l);
  if (!here) return null;
  const tick = here.start + eventTicks(here.event);
  if (tick < measureTicks(s, l.measure)) return { ...l, tick };
  if (l.measure + 1 < s.measures) return { ...l, measure: l.measure + 1, tick: 0 };
  return null;
}

export function prevLoc(s: Score, l: Loc): Loc | null {
  const here = eventAt(s, l);
  if (!here) return null;
  if (here.index > 0) {
    const evs = staffEvents(s, l);
    return { ...l, tick: here.start - eventTicks(evs[here.index - 1]) };
  }
  if (l.measure > 0) {
    const evs = staffEvents(s, { ...l, measure: l.measure - 1 });
    const last = evs[evs.length - 1];
    return { ...l, measure: l.measure - 1, tick: measureTicks(s, l.measure - 1) - eventTicks(last) };
  }
  return null;
}

/** The next event after this one, crossing barlines (for ties). */
export function followingEvent(s: Score, l: Loc): Event | null {
  const n = nextLoc(s, l);
  return n ? eventAt(s, n)?.event ?? null : null;
}

// ---------- Writing ----------

/** Merge runs of rests so they read naturally. */
export function normalize(evs: Event[], measureLen: number, beat = 480, from = 0): Event[] {
  const out: Event[] = [];
  let t = from;
  let restStart = -1;
  let restLen = 0;
  const flush = () => {
    if (restStart >= 0 && restLen > 0) out.push(...restsFor(restStart, restLen, measureLen, beat));
    restStart = -1;
    restLen = 0;
  };
  for (const e of evs) {
    const len = eventTicks(e);
    if (e.rest && !e.tuplet && !e.dynamic && !e.technique && !e.pedal && !e.pedalEnd) {
      if (restStart < 0) restStart = t;
      restLen += len;
    } else {
      flush();
      out.push(e);
    }
    t += len;
  }
  if (t < measureLen) {
    if (restStart < 0) restStart = t;
    restLen += measureLen - t;
  }
  flush();
  return out;
}

/** Replace [start, start+len) of a measure with new events (start must be an event boundary). */
function replaceRange(evs: Event[], start: number, len: number, insert: Event[], measureLen: number, beat: number): Event[] {
  const before: Event[] = [];
  const after: Event[] = [];
  let tailRest = 0;
  let t = 0;
  const end = start + len;
  // A tuplet is one unit: writing over any of it replaces all of it.
  const groups = tupletSpans(evs);
  for (const e of evs) {
    const el = eventTicks(e);
    const eEnd = t + el;
    const [a, b] = e.tuplet ? groups.get(e.tuplet.id)! : [t, eEnd];
    if (b <= start) before.push(e);
    else if (a >= end) after.push(e);
    else if (e.tuplet) {
      if (t === a && a < start) before.push(...restsFor(a, start - a, measureLen, beat));
      if (b > end) tailRest = Math.max(tailRest, b - end);
    } else {
      if (t < start) {
        // Writing from the middle of an event: keep its first part.
        if (e.rest) before.push(...restsFor(t, start - t, measureLen, beat));
        else
          for (const pc of splitTicks(start - t))
            before.push({ ...e, id: uid(), dur: pc.dur, dots: pc.dots, notes: e.notes.map((n) => ({ ...n })) });
      }
      if (eEnd > end) tailRest = eEnd - end; // an overwritten note's leftover becomes rest
    }
    t = eEnd;
  }
  const rests = tailRest ? restsFor(end, tailRest, measureLen, beat) : [];
  // Tidy the rests after what was written (never before it, so the input cursor stays put).
  return [...before, ...insert, ...normalize([...rests, ...after], measureLen, beat, end)];
}

/** Where each tuplet in a bar starts and ends. */
function tupletSpans(evs: Event[]): Map<string, [number, number]> {
  const out = new Map<string, [number, number]>();
  let t = 0;
  for (const e of evs) {
    const len = eventTicks(e);
    if (e.tuplet) {
      const sp = out.get(e.tuplet.id);
      out.set(e.tuplet.id, sp ? [sp[0], t + len] : [t, t + len]);
    }
    t += len;
  }
  return out;
}

/** The tuplet around a tick in a bar (not just starting there): its events and where it starts. */
export function tupletAt(evs: Event[], tick: number): { first: number; count: number; start: number; end: number; t: Tuplet } | null {
  let t = 0;
  for (let i = 0; i < evs.length; i++) {
    const e = evs[i];
    if (e.tuplet) {
      let j = i;
      let end = t + eventTicks(e);
      while (j + 1 < evs.length && evs[j + 1].tuplet?.id === e.tuplet.id) end += eventTicks(evs[++j]);
      if (tick >= t && tick < end) return { first: i, count: j - i + 1, start: t, end, t: e.tuplet };
      for (let k = i; k <= j; k++) t += eventTicks(evs[k]);
      i = j;
      continue;
    }
    t += eventTicks(e);
  }
  return null;
}

/**
 * Write inside a tuplet: the note takes its written value, counted in the
 * tuplet's time (a quarter in an eighth triplet fills two of its three
 * places), cut short at the tuplet's end; what's left stays in the tuplet as rests.
 */
function writeInTuplet(
  s: Score, l: Loc, g: NonNullable<ReturnType<typeof tupletAt>>, dur: DurationValue, dots: number,
  notes: NoteHead[] | null, extra: Partial<Event>,
): WriteResult {
  const staff = s.parts[l.part].staves[l.staff];
  const evs = staff[l.measure];
  const members = evs.slice(g.first, g.first + g.count);
  const ratio = g.t.n / g.t.of;
  const whole = members.reduce((a, e) => a + writtenTicks(e), 0);
  const at = Math.round((l.tick - g.start) * ratio);
  const len = Math.min(ticksOf(dur, dots), whole - at);
  const piece = (pc: { dur: DurationValue; dots: number }, rest: boolean, heads: NoteHead[], more: Partial<Event> = {}): Event => ({
    id: uid(), dur: pc.dur, dots: pc.dots, rest, notes: heads.map((n) => ({ ...n })), tuplet: { ...g.t }, ...more,
  });
  const before: Event[] = [];
  const after: Event[] = [];
  let tail = 0;
  let t = 0;
  for (const e of members) {
    const w = writtenTicks(e);
    if (t + w <= at) before.push(e);
    else if (t >= at + len) after.push(e);
    else {
      if (t < at) for (const pc of splitTicks(at - t)) before.push(piece(pc, e.rest, e.notes));
      if (t + w > at + len) tail = t + w - (at + len);
    }
    t += w;
  }
  const value = len === ticksOf(dur, dots) ? [{ dur, dots }] : splitTicks(len);
  const insert = value.map((pc, i) => piece(pc, !notes, notes ?? [], i === 0 ? extra : {}));
  if (notes && insert.length > 1) insert.slice(0, -1).forEach((e) => e.notes.forEach((n) => (n.tie = true)));
  const rests = splitTicks(tail).map((pc) => piece(pc, true, []));
  evs.splice(g.first, g.count, ...before, ...insert, ...rests, ...after);
  const tick = l.tick + Math.round(len / ratio);
  if (tick >= measureTicks(s, l.measure)) {
    if (l.measure + 1 >= s.measures) appendMeasures(s, 1);
    return { first: l, next: { ...l, measure: l.measure + 1, tick: 0 } };
  }
  return { first: l, next: { ...l, tick } };
}

/**
 * Make a triplet of `total` at a location: three of the next shorter value
 * in its time (a quarter becomes three triplet eighths). A selected note
 * keeps its pitch in the first place. Returns why not, if it can't.
 */
export function makeTriplet(s: Score, l: Loc, total: DurationValue, notes: NoteHead[] | null): string {
  const i = DURATIONS.indexOf(total);
  const inner = DURATIONS[i + 1];
  if (!inner) return 'Triplets need a value longer than a 32nd';
  const staff = s.parts[l.part].staves[l.staff];
  if (tupletAt(staff[l.measure], l.tick)) return 'That is already in a tuplet';
  const mLen = measureTicks(s, l.measure);
  const len = ticksOf(total);
  if (l.tick + len > mLen) return 'A triplet has to fit in the bar';
  const t: Tuplet = { id: uid(), n: 3, of: 2 };
  const insert: Event[] = [0, 1, 2].map((k) => ({
    id: uid(), dur: inner, dots: 0, rest: !(k === 0 && notes), notes: k === 0 && notes ? notes.map((n) => ({ ...n, tie: false })) : [],
    tuplet: { ...t },
  }));
  staff[l.measure] = replaceRange(staff[l.measure], l.tick, len, insert, mLen, beatTicks(s, l.measure));
  return '';
}

export interface WriteResult {
  first: Loc;
  next: Loc;
}

/**
 * Write a note, chord or rest at a location, overwriting what's there.
 * Longer than the rest of the bar: split into tied notes across the barline
 * (adding measures at the end if needed).
 */
export function write(
  s: Score, l: Loc, dur: DurationValue, dots: number, notes: NoteHead[] | null, extra: Partial<Event> = {},
): WriteResult {
  const inside = l.measure < s.measures ? tupletAt(s.parts[l.part].staves[l.staff][l.measure], l.tick) : null;
  if (inside) return writeInTuplet(s, l, inside, dur, dots, notes, extra);
  let remaining = ticksOf(dur, dots);
  let m = l.measure;
  let tick = l.tick;
  let firstPiece = true;
  while (remaining > 0) {
    if (m >= s.measures) appendMeasures(s, 1);
    const mLen = measureTicks(s, m);
    const take = Math.min(remaining, mLen - tick);
    const pieces = take === ticksOf(dur, dots) ? [{ dur, dots }] : splitTicks(take);
    const insert: Event[] = pieces.map((pc, i) => {
      const lastOverall = i === pieces.length - 1 && take === remaining;
      return {
        id: uid(), dur: pc.dur, dots: pc.dots, rest: !notes,
        notes: notes ? notes.map((n) => ({ ...n, tie: lastOverall ? n.tie : true })) : [],
        ...(firstPiece && i === 0 ? extra : {}),
      };
    });
    const staff = s.parts[l.part].staves[l.staff];
    staff[m] = replaceRange(staff[m], tick, take, insert, mLen, beatTicks(s, m));
    remaining -= take;
    firstPiece = false;
    if (remaining > 0) {
      m++;
      tick = 0;
    } else tick += take;
  }
  let next: Loc = { ...l, measure: m, tick };
  if (tick >= measureTicks(s, m)) {
    // Ran to the end of the score: add a bar so entry can carry on.
    if (m + 1 >= s.measures) appendMeasures(s, 1);
    next = { ...l, measure: m + 1, tick: 0 };
  }
  return { first: l, next };
}

/** Turn an event into a rest (and tidy the rests around it). */
export function eraseAt(s: Score, l: Loc) {
  const here = eventAt(s, l);
  if (!here) return;
  const staff0 = s.parts[l.part].staves[l.staff];
  const g = here.event.tuplet && here.event.rest ? tupletAt(staff0[l.measure], l.tick) : null;
  if (g && staff0[l.measure].slice(g.first, g.first + g.count).every((e) => e.rest)) {
    // Deleting a tuplet that's only rests takes the tuplet away.
    const evs = staff0[l.measure];
    evs.splice(g.first, g.count, ...splitTicks(g.end - g.start).map((pc) => ({ id: uid(), dur: pc.dur, dots: pc.dots, rest: true, notes: [] })));
    staff0[l.measure] = normalize(evs, measureTicks(s, l.measure), beatTicks(s, l.measure));
    return;
  }
  here.event.rest = true;
  here.event.notes = [];
  here.event.articulations = undefined;
  here.event.arpeggio = undefined;
  const staff = s.parts[l.part].staves[l.staff];
  here.event.slurStart = here.event.slurEnd = undefined;
  staff[l.measure] = normalize(staff[l.measure], measureTicks(s, l.measure), beatTicks(s, l.measure));
}

// ---------- Pitch and display ----------

export interface Display {
  def: InstrumentDef;
  /** Interval from concert to what's shown, including any key respelling. */
  shift: { steps: number; semitones: number };
  keyFifths: number;
}

/**
 * How a part is shown in bar m: written pitch for transposing instruments
 * (unless the score is in concert pitch), in the key in force at that bar.
 */
export function displayFor(s: Score, partIndex: number, concert: boolean, m = 0): Display {
  const def = instrumentById(s.parts[partIndex].instrument);
  const iv = !concert && def.transpose ? def.transpose : { steps: 0, semitones: 0 };
  let key = keyAt(s, m) + intervalFifths(iv);
  let respell = 0;
  if (key > 7) {
    key -= 12;
    respell = 1; // e.g. G# major becomes Ab major: each note moves up a diminished second
  } else if (key < -7) {
    key += 12;
    respell = -1;
  }
  if (def.kit) key = 0;
  return { def, shift: { steps: iv.steps + respell, semitones: iv.semitones }, keyFifths: key };
}

export const toDisplay = (p: Pitch, d: Display) => transpose(p, d.shift);
export const fromDisplay = (p: Pitch, d: Display) => transpose(p, invert(d.shift));

/** Pitch for a letter key: in the key signature, in the octave nearest the previous note. */
export function letterPitch(step: Pitch['step'], previous: Pitch | null, d: Display, clefMiddle: Pitch): Pitch {
  const ref = previous ? diatonic(previous) : diatonic(clefMiddle);
  const base = fromDiatonic(ref);
  let best: Pitch | null = null;
  for (const oct of [base.octave - 1, base.octave, base.octave + 1]) {
    const cand: Pitch = { step, octave: oct, alter: keyAlter(d.keyFifths, step) };
    if (!best || Math.abs(diatonic(cand) - ref) < Math.abs(diatonic(best) - ref)) best = cand;
  }
  return best!;
}

/** A semitone up or down, spelled the way a musician would write it. */
export function chromatic(p: Pitch, dir: 1 | -1): Pitch {
  const d = diatonic(p);
  if (dir === 1) {
    if (p.alter < 0) return { ...p, alter: p.alter + 1 };
    if (p.alter === 0 && p.step !== 'E' && p.step !== 'B') return { ...p, alter: 1 };
    const up = fromDiatonic(d + 1);
    return transposeToMidi(up, p, 1);
  }
  if (p.alter > 0) return { ...p, alter: p.alter - 1 };
  if (p.alter === 0 && p.step !== 'C' && p.step !== 'F') return { ...p, alter: -1 };
  const down = fromDiatonic(d - 1);
  return transposeToMidi(down, p, -1);
}

function transposeToMidi(target: Pitch, from: Pitch, delta: number): Pitch {
  const want = midiValue(from) + delta;
  return { ...target, alter: want - midiValue({ ...target, alter: 0 }) };
}
const midiValue = (p: Pitch) => (p.octave + 1) * 12 + [0, 2, 4, 5, 7, 9, 11][['C', 'D', 'E', 'F', 'G', 'A', 'B'].indexOf(p.step)] + p.alter;

export const octave = (p: Pitch, dir: 1 | -1): Pitch => ({ ...p, octave: p.octave + dir });

/** The middle line of a clef, as a default for the first note. */
export function clefMiddle(clef: string): Pitch {
  switch (clef) {
    case 'bass': return { step: 'D', octave: 3, alter: 0 };
    case 'alto': return { step: 'C', octave: 4, alter: 0 };
    case 'tenor': return { step: 'A', octave: 3, alter: 0 };
    default: return { step: 'B', octave: 4, alter: 0 };
  }
}

/** A percussion-kit note head for a sound. */
export function kitHead(key: number): NoteHead {
  const k = kitSound(key);
  return { pitch: { ...k.pos }, sound: k.key };
}

// ---------- Marks ----------

export function toggleArticulation(e: Event, a: Articulation) {
  const list = new Set(e.articulations ?? []);
  if (list.has(a)) list.delete(a);
  else {
    list.add(a);
    if (a === 'staccato') list.delete('tenuto');
    if (a === 'tenuto') list.delete('staccato');
    if (a === 'accent') list.delete('marcato');
    if (a === 'marcato') list.delete('accent');
  }
  e.articulations = list.size ? [...list] : undefined;
}

export function setDynamic(e: Event, d: Dynamic | undefined) {
  e.dynamic = e.dynamic === d ? undefined : d;
}

export function setTechnique(e: Event, t: Technique | undefined) {
  e.technique = e.technique === t ? undefined : t;
}

// ---------- Slurs and hairpins ----------

interface Placed {
  e: Event;
  loc: Loc;
}

/** Every event on a staff, in order, with where it is. */
function staffWalk(s: Score, part: number, staff: number): Placed[] {
  const out: Placed[] = [];
  s.parts[part].staves[staff].forEach((evs, measure) => {
    let tick = 0;
    for (const e of evs) {
      out.push({ e, loc: { part, staff, measure, tick } });
      tick += eventTicks(e);
    }
  });
  return out;
}

type SpanKind = 'slur' | 'hairpin';
const isStart = (e: Event, k: SpanKind) => (k === 'slur' ? !!e.slurStart : !!e.hairpin);
const isEnd = (e: Event, k: SpanKind) => (k === 'slur' ? !!e.slurEnd : !!e.hairpinEnd);
function clearStart(e: Event, k: SpanKind) {
  if (k === 'slur') delete e.slurStart;
  else delete e.hairpin;
}
function clearEnd(e: Event, k: SpanKind) {
  if (k === 'slur') delete e.slurEnd;
  else delete e.hairpinEnd;
}

/** The spans on a staff, as [start, end] indexes into its walk. Assumes they're tidy (see cleanSpans). */
function spans(walk: Placed[], k: SpanKind): [number, number][] {
  const out: [number, number][] = [];
  let open = -1;
  walk.forEach(({ e }, i) => {
    if (isEnd(e, k) && open >= 0) {
      out.push([open, i]);
      open = -1;
    }
    if (isStart(e, k)) open = i;
  });
  return out;
}

/**
 * Keep slurs and hairpins whole after edits: a start needs an end after it,
 * slurs start and end on notes, and an end with no start is dropped.
 */
export function cleanSpans(s: Score) {
  s.parts.forEach((p, pi) =>
    p.staves.forEach((_, si) => {
      const walk = staffWalk(s, pi, si);
      for (const k of ['slur', 'hairpin'] as SpanKind[]) {
        let open: Event | null = null;
        for (const { e } of walk) {
          if (k === 'slur' && e.rest) {
            clearStart(e, k);
            clearEnd(e, k);
            continue;
          }
          if (isEnd(e, k)) {
            if (open) open = null;
            else clearEnd(e, k);
          }
          if (isStart(e, k)) {
            if (open) clearStart(open, k);
            open = e;
          }
        }
        if (open) clearStart(open, k);
      }
      // Pedals: a start runs to the next end (which can be on the same event); one with no end is dropped.
      let down: Event | null = null;
      for (const { e } of walk) {
        if (e.pedal) {
          if (down) delete down.pedal;
          down = e;
        }
        if (e.pedalEnd) {
          if (down) down = null;
          else delete e.pedalEnd;
        }
      }
      if (down) delete down.pedal;
    }),
  );
}

/** The pedals on a staff, as [down, up] indexes into its walk. Assumes they're tidy (see cleanSpans). */
function pedalSpans(walk: Placed[]): [number, number][] {
  const out: [number, number][] = [];
  let down = -1;
  walk.forEach(({ e }, i) => {
    if (e.pedal) down = i;
    if (e.pedalEnd && down >= 0) {
      out.push([down, i]);
      down = -1;
    }
  });
  return out;
}

/**
 * The pedal key (P) on the selected note or rest: under a pedal, take it
 * away; straight after one, carry it on to here; otherwise pedal just this one.
 */
export function togglePedal(s: Score, l: Loc): string {
  const walk = staffWalk(s, l.part, l.staff);
  const i = walk.findIndex((w) => w.loc.measure === l.measure && w.loc.tick === l.tick);
  if (i < 0) return '';
  const list = pedalSpans(walk);
  const inside = list.find(([a, b]) => a <= i && i <= b);
  if (inside) {
    delete walk[inside[0]].e.pedal;
    delete walk[inside[1]].e.pedalEnd;
    return 'Pedal removed';
  }
  if (list.some(([, b]) => b === i - 1)) {
    delete walk[i - 1].e.pedalEnd;
    walk[i].e.pedalEnd = true;
    return 'Pedal extended';
  }
  walk[i].e.pedal = true;
  walk[i].e.pedalEnd = true;
  return 'Pedal added';
}

/**
 * While writing with the pedal down, a newly written note or rest goes under
 * it: a fresh pedal starts on it, or the one on the event before carries on to it.
 */
export function pedalOnto(s: Score, l: Loc, fresh: boolean) {
  const walk = staffWalk(s, l.part, l.staff);
  const i = walk.findIndex((w) => w.loc.measure === l.measure && w.loc.tick === l.tick);
  if (i < 0) return;
  const here = walk[i].e;
  const prev = walk[i - 1]?.e;
  if (!fresh && prev?.pedalEnd) delete prev.pedalEnd;
  else here.pedal = true;
  here.pedalEnd = true;
}

/**
 * The slur key (S), and the hairpin keys (< and >), on the selected note:
 * on a note already in one, take it away (or, for a hairpin of the other
 * kind, turn it round); straight after one, extend it to here; otherwise
 * start one here that runs to the next note.
 */
export function toggleSpan(s: Score, l: Loc, kind: 'slur' | Hairpin): string {
  const k: SpanKind = kind === 'slur' ? 'slur' : 'hairpin';
  const walk = staffWalk(s, l.part, l.staff);
  const i = walk.findIndex((w) => w.loc.measure === l.measure && w.loc.tick === l.tick);
  if (i < 0) return '';
  const here = walk[i].e;
  if (k === 'slur' && here.rest) return 'Slurs go on notes';
  const name = kind === 'slur' ? 'Slur' : kind === 'cresc' ? 'Crescendo' : 'Diminuendo';
  const list = spans(walk, k);
  const inside = list.find(([a, b]) => a <= i && i <= b);
  if (inside) {
    const start = walk[inside[0]].e;
    if (k === 'hairpin' && start.hairpin !== kind) {
      start.hairpin = kind as Hairpin;
      return `${name} instead`;
    }
    clearStart(start, k);
    clearEnd(walk[inside[1]].e, k);
    return `${name} removed`;
  }
  // Straight after one of the same kind: carry it on to this note.
  const prev = i - 1;
  const ending = list.find(([a, b]) => b === prev && (k === 'slur' || walk[a].e.hairpin === kind));
  if (ending && (k === 'hairpin' || !walk[prev].e.rest)) {
    clearEnd(walk[prev].e, k);
    if (k === 'slur') here.slurEnd = true;
    else here.hairpinEnd = true;
    return `${name} extended`;
  }
  const next = walk[i + 1];
  if (!next || (k === 'slur' && next.e.rest)) return k === 'slur' ? 'A slur needs a note after this one' : '';
  if (k === 'slur') {
    here.slurStart = true;
    next.e.slurEnd = true;
  } else {
    here.hairpin = kind as Hairpin;
    next.e.hairpinEnd = true;
  }
  return `${name} added`;
}

/** In hairpin mode, a newly written note or rest carries the hairpin on from the event before it. */
export function spanOnto(s: Score, l: Loc, kind: Hairpin) {
  const walk = staffWalk(s, l.part, l.staff);
  const i = walk.findIndex((w) => w.loc.measure === l.measure && w.loc.tick === l.tick);
  if (i < 1) return;
  const prev = walk[i - 1].e;
  if (prev.hairpinEnd) delete prev.hairpinEnd;
  else prev.hairpin = kind;
  walk[i].e.hairpinEnd = true;
}

/** In slur mode, a newly written note joins the slur from the note just before it. */
export function slurOnto(s: Score, l: Loc) {
  const walk = staffWalk(s, l.part, l.staff);
  const i = walk.findIndex((w) => w.loc.measure === l.measure && w.loc.tick === l.tick);
  if (i < 1 || walk[i].e.rest || walk[i - 1].e.rest) return;
  const prev = walk[i - 1].e;
  if (prev.slurEnd) delete prev.slurEnd;
  else prev.slurStart = true;
  walk[i].e.slurEnd = true;
}

// ---------- Ranges, copy and paste ----------

/** A block of time across some staves: [start, end) in ticks from the start of the score. */
export interface Range {
  staves: [number, number][];
  start: number;
  end: number;
}

/** Every staff in score order, as [part, staff]. */
export function flatStaves(s: Score): [number, number][] {
  const out: [number, number][] = [];
  s.parts.forEach((p, pi) => p.staves.forEach((_, si) => out.push([pi, si])));
  return out;
}

/** Ticks from the start of the score to a point in bar m. */
export function absTick(s: Score, m: number, tick: number): number {
  let a = 0;
  for (let i = 0; i < m; i++) a += measureTicks(s, i);
  return a + tick;
}

/** The bar and tick of a point counted from the start of the score. */
export function locAt(s: Score, part: number, staff: number, abs: number): Loc {
  let m = 0;
  while (m < s.measures && abs >= measureTicks(s, m)) abs -= measureTicks(s, m++);
  return { part, staff, measure: m, tick: abs };
}

/** The events that start inside a range, staff by staff, with where they are. */
export function rangeEvents(s: Score, r: Range): Placed[][] {
  return r.staves.map(([pi, si]) => {
    const out: Placed[] = [];
    let a = 0;
    s.parts[pi].staves[si].forEach((evs, measure) => {
      let tick = 0;
      for (const e of evs) {
        if (a + tick >= r.start && a + tick < r.end) out.push({ e, loc: { part: pi, staff: si, measure, tick } });
        tick += eventTicks(e);
      }
      a += measureTicks(s, measure);
    });
    return out;
  });
}

/** A rest in an event's place, keeping only its length (and its tuplet). */
function restOf(e: Event): Event {
  const r: Event = { id: e.id, dur: e.dur, dots: e.dots, rest: true, notes: [] };
  if (e.fullBar) r.fullBar = e.fullBar;
  if (e.tuplet) r.tuplet = e.tuplet;
  return r;
}

/**
 * Turn everything that starts in [start, end) on a staff into rests. A tuplet
 * wholly inside goes (as do any it overlaps, with `dissolve`, which pasting
 * needs so it can write freely); one only partly inside keeps its place.
 */
export function clearRange(s: Score, part: number, staff: number, start: number, end: number, dissolve = false) {
  const staves = s.parts[part].staves[staff];
  let a = 0;
  for (let m = 0; m < s.measures && a < end; m++) {
    const len = measureTicks(s, m);
    if (a + len > start) {
      const evs = staves[m];
      const groups = tupletSpans(evs);
      const out: Event[] = [];
      let t = 0;
      for (const e of evs) {
        const at = a + t;
        t += eventTicks(e);
        if (e.tuplet) {
          const [ga, gb] = groups.get(e.tuplet.id)!.map((x) => x + a);
          const whole = ga >= start && gb <= end;
          if (whole || (dissolve && ga < end && gb > start)) {
            if (at === ga) out.push(...splitTicks(gb - ga).map((pc) => ({ id: uid(), dur: pc.dur, dots: pc.dots, rest: true, notes: [] })));
            continue;
          }
        }
        out.push(at >= start && at < end ? restOf(e) : e);
      }
      staves[m] = normalize(out, len, beatTicks(s, m));
    }
    a += len;
  }
}

/** One staff's worth of copied music: notes and rests in order, with tuplets kept whole. */
export type ClipItem = { e: Event } | { tuplet: Event[] };
export interface Clip {
  length: number;
  staves: { kit: boolean; items: ClipItem[] }[];
}

const clone = (e: Event): Event => structuredClone(e);
const restPieces = (ticks: number): ClipItem[] =>
  splitTicks(ticks).map((pc) => ({ e: { id: '', dur: pc.dur, dots: pc.dots, rest: true, notes: [] } }));
const itemTicks = (it: ClipItem) => ('e' in it ? ticksOf(it.e.dur, it.e.dots) : it.tuplet.reduce((a, e) => a + eventTicks(e), 0));

/**
 * Copy a range. Something that starts before it is left out (a rest takes its
 * place); a note that runs past its end is cut there. A tuplet is copied only
 * if all of it is inside.
 */
export function copyRange(s: Score, r: Range): Clip {
  const staves = r.staves.map(([pi, si]) => {
    const items: ClipItem[] = [];
    let pos = r.start;
    let a = 0;
    s.parts[pi].staves[si].forEach((evs, m) => {
      const groups = tupletSpans(evs);
      let t = 0;
      for (const e of evs) {
        const at = a + t;
        const len = eventTicks(e);
        t += len;
        if (at < r.start || at >= r.end) continue;
        if (e.tuplet) {
          const [ga, gb] = groups.get(e.tuplet.id)!.map((x) => x + a);
          if (ga < r.start || gb > r.end || at !== ga) continue;
          items.push(...restPieces(ga - pos));
          items.push({ tuplet: evs.filter((x) => x.tuplet?.id === e.tuplet!.id).map(clone) });
          pos = gb;
          continue;
        }
        items.push(...restPieces(at - pos));
        if (e.rest || e.fullBar) {
          const keep = e.dynamic || e.technique ? { dynamic: e.dynamic, technique: e.technique } : {};
          const pieces = restPieces(Math.min(len, r.end - at));
          if (pieces[0]) Object.assign((pieces[0] as { e: Event }).e, keep);
          items.push(...pieces);
        } else if (at + len > r.end) {
          const pieces = splitTicks(r.end - at);
          pieces.forEach((pc, i) => {
            const c = clone(e);
            c.dur = pc.dur;
            c.dots = pc.dots;
            for (const n of c.notes) n.tie = i < pieces.length - 1;
            items.push({ e: c });
          });
        } else items.push({ e: clone(e) });
        pos = Math.min(r.end, at + len);
      }
      a += measureTicks(s, m);
    });
    items.push(...restPieces(r.end - pos));
    // A tie out of the range has nothing to tie to.
    const last = [...items].reverse().find((it) => ('e' in it ? !it.e.rest : true));
    const lastEvent = last && ('e' in last ? last.e : last.tuplet[last.tuplet.length - 1]);
    lastEvent?.notes.forEach((n) => delete n.tie);
    return { kit: !!instrumentById(s.parts[pi].instrument).kit, items };
  });
  return { length: r.end - r.start, staves };
}

/**
 * Halve (0.5) or double (2) every note value in a clip. Says why not if a
 * value can't be (no 64ths); a doubled whole note becomes two tied ones.
 */
export function scaleClip(c: Clip, factor: 0.5 | 2): Clip | string {
  const step = factor === 2 ? -1 : 1;
  const shift = (e: Event): Event[] | null => {
    const d = DURATIONS[DURATIONS.indexOf(e.dur) + step];
    if (d) return [{ ...clone(e), dur: d }];
    if (factor === 0.5 || e.tuplet) return null;
    const first = clone(e);
    const second = { ...clone(e), id: uid() };
    first.notes.forEach((n) => (n.tie = !e.rest));
    delete second.dynamic;
    delete second.technique;
    delete second.articulations;
    delete second.arpeggio;
    delete second.slurStart;
    delete second.hairpin;
    delete first.slurEnd;
    delete first.hairpinEnd;
    delete second.pedal;
    delete first.pedalEnd;
    return [first, second];
  };
  const staves: Clip['staves'] = [];
  for (const st of c.staves) {
    const items: ClipItem[] = [];
    for (const it of st.items) {
      if ('e' in it) {
        const out = shift(it.e);
        if (!out) return factor === 2 ? 'Nothing is longer than a whole note' : 'Nothing is shorter than a 32nd note';
        items.push(...out.map((e) => ({ e })));
      } else {
        const out = it.tuplet.map(shift);
        if (out.some((x) => !x || x.length > 1)) return factor === 2 ? 'That triplet is as long as it can be' : 'A triplet of 32nds can’t be halved';
        items.push({ tuplet: out.map((x) => x![0]) });
      }
    }
    staves.push({ kit: st.kit, items });
  }
  return { length: c.length * factor, staves };
}

export interface PasteResult {
  range: Range;
  /** Triplets that would have crossed a barline where they landed, so became rests. */
  lost: number;
  /** Staves where the music didn't fit (percussion into pitched instruments, or the other way round). */
  skipped: number;
}

/** Paste a clip at a location, over what's there, a staff of the clip on each staff from there down. */
export function paste(s: Score, c: Clip, at: Loc): PasteResult {
  const flat = flatStaves(s);
  const i0 = flat.findIndex(([p, st]) => p === at.part && st === at.staff);
  const start = absTick(s, at.measure, at.tick);
  const end = start + c.length;
  while (absTick(s, s.measures, 0) < end) appendMeasures(s, 1);
  let lost = 0;
  let skipped = 0;
  const used: [number, number][] = [];
  c.staves.forEach((st, k) => {
    const target = flat[i0 + k];
    if (!target) return;
    const [pi, si] = target;
    used.push(target);
    clearRange(s, pi, si, start, end, true);
    const fits = st.kit === !!instrumentById(s.parts[pi].instrument).kit;
    if (!fits) skipped++;
    let pos = start;
    for (const it of st.items) {
      const len = itemTicks(it);
      const l = locAt(s, pi, si, pos);
      pos += len;
      if ('e' in it) {
        const e = it.e;
        const notes = e.rest || !fits ? null : e.notes.map((n) => ({ ...n }));
        const extra: Partial<Event> = {};
        for (const key of ['dynamic', 'technique'] as const) if (e[key]) (extra as Record<string, unknown>)[key] = e[key];
        if (notes) {
          for (const key of ['articulations', 'arpeggio', 'slurStart', 'slurEnd', 'hairpin', 'hairpinEnd', 'pedal', 'pedalEnd'] as const)
            if (e[key]) (extra as Record<string, unknown>)[key] = structuredClone(e[key]);
        }
        if (!notes && !extra.dynamic && !extra.technique) continue; // a rest: already there
        write(s, l, e.dur, e.dots, notes, extra);
        continue;
      }
      const mLen = measureTicks(s, l.measure);
      if (l.tick + len > mLen) {
        lost++;
        continue;
      }
      const t: Tuplet = { ...it.tuplet[0].tuplet!, id: uid() };
      const members = it.tuplet.map((e) => {
        const x = fits ? clone(e) : restOf(e);
        x.id = uid();
        x.tuplet = { ...t };
        return x;
      });
      const evs = s.parts[pi].staves[si];
      evs[l.measure] = replaceRange(evs[l.measure], l.tick, len, members, mLen, beatTicks(s, l.measure));
    }
  });
  return { range: { staves: used, start, end }, lost, skipped };
}

// ---------- History ----------

export class History {
  private undoStack: string[] = [];
  private redoStack: string[] = [];

  constructor(private limit = 200) {}

  /** Call before changing the score. */
  push(s: Score) {
    this.undoStack.push(JSON.stringify(s));
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack = [];
  }

  undo(current: Score): Score | null {
    const prev = this.undoStack.pop();
    if (!prev) return null;
    this.redoStack.push(JSON.stringify(current));
    return JSON.parse(prev);
  }

  redo(current: Score): Score | null {
    const next = this.redoStack.pop();
    if (!next) return null;
    this.undoStack.push(JSON.stringify(current));
    return JSON.parse(next);
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }

  clear() {
    this.undoStack = [];
    this.redoStack = [];
  }
}

export const ALL_INSTRUMENTS = INSTRUMENTS;
