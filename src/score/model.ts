/**
 * The score: what's written, independent of how it's drawn or played.
 *
 * Pitches are stored at concert pitch with their spelling (step + alter),
 * so transposing instruments can be shown at written pitch or concert pitch.
 * Every measure of every staff always adds up exactly to the time signature:
 * gaps are filled with rests.
 */

export type Step = 'C' | 'D' | 'E' | 'F' | 'G' | 'A' | 'B';
export const STEPS: Step[] = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const STEP_SEMITONES = [0, 2, 4, 5, 7, 9, 11];

export interface Pitch {
  step: Step;
  octave: number; // scientific: C4 = middle C
  alter: number; // -2..2
}

export type DurationValue = 'w' | 'h' | 'q' | '8' | '16' | '32';
export const DURATIONS: DurationValue[] = ['w', 'h', 'q', '8', '16', '32'];
export const TICKS_PER_QUARTER = 480;
const BASE_TICKS: Record<DurationValue, number> = { w: 1920, h: 960, q: 480, '8': 240, '16': 120, '32': 60 };

export type Articulation = 'staccato' | 'accent' | 'tenuto' | 'marcato';
export type Dynamic = 'ppp' | 'pp' | 'p' | 'mp' | 'mf' | 'f' | 'ff' | 'fff' | 'sfz' | 'fp';
export type Technique = 'pizz.' | 'arco' | 'trem.' | 'ord.' | 'con sord.' | 'senza sord.' | 'motor on' | 'motor off';
export type Hairpin = 'cresc' | 'dim';

export interface NoteHead {
  pitch: Pitch; // concert pitch; for the percussion kit, the pitch is only its staff position
  tie?: boolean; // tied to the same pitch in the next event
  sound?: number; // percussion kit key
}

export interface Event {
  id: string;
  dur: DurationValue;
  dots: number;
  rest: boolean;
  notes: NoteHead[]; // empty for rests; several for chords
  articulations?: Articulation[];
  /** A rolled chord (arpeggio): its notes are played one after another, quickly, from the bottom up. */
  arpeggio?: boolean;
  dynamic?: Dynamic;
  technique?: Technique;
  /** A whole-bar rest: drawn as a centred whole rest, lasting the whole bar in any time signature. */
  fullBar?: number;
  /** A slur starts or ends on this note (it runs to the next slurEnd on the staff). */
  slurStart?: boolean;
  slurEnd?: boolean;
  /** A hairpin starts here and runs to the next hairpinEnd on the staff. */
  hairpin?: Hairpin;
  hairpinEnd?: boolean;
  /**
   * The sustain pedal goes down at the start of this event, and comes up at
   * the end of the next event with pedalEnd on the staff (which can be this one).
   */
  pedal?: boolean;
  pedalEnd?: boolean;
  /**
   * Part of a tuplet: `n` notes in the time of `of` (a triplet is 3 in the time of 2).
   * Every event of one tuplet shares its id, and they sit together in one bar.
   */
  tuplet?: Tuplet;
}

export interface Tuplet {
  id: string;
  n: number;
  of: number;
}

/** What changes at the start of a bar. Bar 1's values are the score's own timeSig, keyFifths and tempo. */
export interface BarChange {
  timeSig?: [number, number];
  keyFifths?: number;
  tempo?: number;
}

export interface Part {
  id: string;
  instrument: string; // id in INSTRUMENTS (and the sample library)
  name?: string; // override, e.g. "Horn 1"
  /** One list of measures per staff (two for piano, harp, ...). */
  staves: Event[][][];
}

export interface Score {
  version: 1;
  title: string;
  composer: string;
  tempo: number; // quarter notes per minute
  timeSig: [number, number];
  keyFifths: number; // -7 (7 flats) .. 7 (7 sharps), concert pitch
  measures: number;
  parts: Part[];
  /** Changes of time signature, key or tempo, by bar index (from 1: bar 2 onwards). */
  changes?: Record<number, BarChange>;
}

let counter = 0;
export const uid = () => `${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function ticksOf(dur: DurationValue, dots = 0): number {
  let t = BASE_TICKS[dur];
  let add = t / 2;
  for (let i = 0; i < dots; i++) {
    t += add;
    add /= 2;
  }
  return t;
}
/** How long an event lasts: its written value, shortened in a tuplet (a triplet eighth is 2/3 of an eighth). */
export const eventTicks = (e: Event) => e.fullBar ?? (e.tuplet ? (ticksOf(e.dur, e.dots) * e.tuplet.of) / e.tuplet.n : ticksOf(e.dur, e.dots));
/** An event's written value, ignoring any tuplet. */
export const writtenTicks = (e: Event) => ticksOf(e.dur, e.dots);
// ---------- Bars: time signature, key and tempo in force at each bar ----------

type Meter = Pick<Score, 'timeSig' | 'keyFifths' | 'tempo' | 'changes'>;

function lastChange<K extends keyof BarChange>(s: Meter, m: number, k: K): BarChange[K] | undefined {
  let found: BarChange[K] | undefined;
  let at = -1;
  for (const key in s.changes ?? {}) {
    const i = Number(key);
    const v = s.changes![i][k];
    if (v !== undefined && i <= m && i > at) {
      at = i;
      found = v;
    }
  }
  return found;
}

export const timeSigAt = (s: Meter, m: number): [number, number] => lastChange(s, m, 'timeSig') ?? s.timeSig;
export const keyAt = (s: Meter, m: number): number => lastChange(s, m, 'keyFifths') ?? s.keyFifths;
export const tempoAt = (s: Meter, m: number): number => lastChange(s, m, 'tempo') ?? s.tempo;
/** Ticks in bar m. */
export const measureTicks = (s: Meter, m: number) => {
  const [n, d] = timeSigAt(s, m);
  return (n * 1920) / d;
};
/** What changes at the start of bar m (nothing for bar 1, whose values are the score's own). */
export const changeAt = (s: Meter, m: number): BarChange => (m > 0 && s.changes?.[m]) || {};

/** Split a length into notatable durations, longest first (e.g. 5 eighths = half + eighth). */
export function splitTicks(ticks: number): { dur: DurationValue; dots: number }[] {
  const out: { dur: DurationValue; dots: number }[] = [];
  let left = ticks;
  while (left >= 60) {
    let best: { dur: DurationValue; dots: number } | null = null;
    for (const dur of DURATIONS) {
      for (const dots of [1, 0]) {
        const t = ticksOf(dur, dots);
        if (t <= left && (!best || t > ticksOf(best.dur, best.dots))) best = { dur, dots };
      }
    }
    if (!best) break;
    out.push(best);
    left -= ticksOf(best.dur, best.dots);
  }
  return out;
}

/**
 * Rests to fill a gap, aligned to beats so they read naturally: first up to
 * the next beat, then whole beats (dotted-quarter rests in 6/8, 9/8, 12/8).
 */
export function restsFor(start: number, length: number, measureLen: number, beat = 480): Event[] {
  if (start === 0 && length === measureLen) {
    return [{ id: uid(), dur: 'w', dots: 0, rest: true, notes: [], fullBar: measureLen }];
  }
  const out: Event[] = [];
  const push = (dur: DurationValue, dots = 0) => out.push({ id: uid(), dur, dots, rest: true, notes: [] });
  let pos = start;
  const end = start + length;
  const plain = (limit: number) => {
    // Largest plain duration that starts on a multiple of itself and fits before limit.
    while (limit - pos >= 60) {
      let chosen: DurationValue = '32';
      for (const dur of DURATIONS) {
        const t = ticksOf(dur);
        if (t <= limit - pos && pos % t === 0 && t <= beat * 2) {
          chosen = dur;
          break;
        }
      }
      push(chosen);
      pos += ticksOf(chosen);
    }
  };
  const compound = beat === 720;
  while (end - pos >= 60) {
    const nextBeat = Math.min(end, Math.ceil((pos + 1) / beat) * beat);
    if (pos % beat !== 0 || end - pos < beat) {
      plain(pos % beat !== 0 ? nextBeat : end);
      continue;
    }
    if (compound) {
      push('q', 1);
      pos += 720;
    } else {
      // Simple time: halves on the half bar, otherwise beat-sized rests.
      const half = ticksOf('h');
      if (pos % half === 0 && end - pos >= half && measureLen % half === 0 && beat <= 480) {
        push('h');
        pos += half;
      } else plain(pos + beat);
    }
  }
  return out;
}

/** The beat a time signature counts in, in ticks. */
export function beatTicks(s: Meter, m: number): number {
  const [num, den] = timeSigAt(s, m);
  if (den === 8 && num % 3 === 0 && num > 3) return 720; // compound: dotted quarters
  return 1920 / den;
}

export function emptyMeasure(s: Score, m: number): Event[] {
  return restsFor(0, measureTicks(s, m), measureTicks(s, m), beatTicks(s, m));
}

// ---------- Pitch arithmetic ----------

export function midiOf(p: Pitch): number {
  return (p.octave + 1) * 12 + STEP_SEMITONES[STEPS.indexOf(p.step)] + p.alter;
}

/** Diatonic position: C0 = 0, D0 = 1 ... (for staff placement). */
export const diatonic = (p: Pitch) => p.octave * 7 + STEPS.indexOf(p.step);

export function fromDiatonic(d: number, alter = 0): Pitch {
  return { step: STEPS[((d % 7) + 7) % 7], octave: Math.floor(d / 7), alter };
}

/** An interval as (diatonic steps, semitones), e.g. major 2nd = (1, 2). */
export interface Interval {
  steps: number;
  semitones: number;
}

export function transpose(p: Pitch, iv: Interval): Pitch {
  const d = diatonic(p) + iv.steps;
  const q = fromDiatonic(d);
  const natural = midiOf(q);
  q.alter = midiOf(p) + iv.semitones - natural;
  return q;
}

export const invert = (iv: Interval): Interval => ({ steps: -iv.steps, semitones: -iv.semitones });

/** Key signature alteration of each step, for a key in fifths. */
export function keyAlter(fifths: number, step: Step): number {
  const sharps: Step[] = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
  const i = sharps.indexOf(step);
  if (fifths > 0) return i < fifths ? 1 : 0;
  if (fifths < 0) return 6 - i < -fifths ? -1 : 0;
  return 0;
}

/** Intervals in fifths: how far a transposition moves the key signature. */
export function intervalFifths(iv: Interval): number {
  // Walk the circle of fifths: a fifth is (4 steps, 7 semitones).
  for (let f = -12; f <= 12; f++) {
    const steps = ((f * 4) % 7 + 7) % 7;
    const semis = ((f * 7) % 12 + 12) % 12;
    if (steps === ((iv.steps % 7) + 7) % 7 && semis === ((iv.semitones % 12) + 12) % 12) return f;
  }
  return 0;
}

export const KEY_NAMES: Record<number, string> = {
  [-7]: 'Cb', [-6]: 'Gb', [-5]: 'Db', [-4]: 'Ab', [-3]: 'Eb', [-2]: 'Bb', [-1]: 'F',
  0: 'C', 1: 'G', 2: 'D', 3: 'A', 4: 'E', 5: 'B', 6: 'F#', 7: 'C#',
};
export const MINOR_NAMES: Record<number, string> = {
  [-7]: 'Ab', [-6]: 'Eb', [-5]: 'Bb', [-4]: 'F', [-3]: 'C', [-2]: 'G', [-1]: 'D',
  0: 'A', 1: 'E', 2: 'B', 3: 'F#', 4: 'C#', 5: 'G#', 6: 'D#', 7: 'A#',
};

export function pitchName(p: Pitch): string {
  const acc = p.alter === 1 ? '♯' : p.alter === -1 ? '♭' : p.alter === 2 ? '𝄪' : p.alter === -2 ? '𝄫' : '';
  return `${p.step}${acc}${p.octave}`;
}
