import type { Interval, Pitch } from './model';

export type Clef = 'treble' | 'bass' | 'alto' | 'tenor' | 'percussion';
export type Family = 'woodwinds' | 'brass' | 'percussion' | 'keyboards' | 'voices' | 'strings';

export interface InstrumentDef {
  id: string; // matches the sample library id
  name: string;
  short: string;
  family: Family;
  clefs: Clef[]; // one per staff
  /** Written = concert + this interval (e.g. B♭ clarinet is written a major 2nd higher). */
  transpose?: Interval;
  /** Staves joined by a brace (keyboards) rather than drawn as separate instruments. */
  brace?: boolean;
  /** Played with a sustain (or damper) pedal, which can be written in its part. */
  pedal?: boolean;
  /** Percussion kit: what each staff position plays. */
  kit?: boolean;
}

const M2 = { steps: 1, semitones: 2 };
const P5 = { steps: 4, semitones: 7 };
const M9 = { steps: 8, semitones: 14 };
const UP8 = { steps: 7, semitones: 12 }; // written an octave higher than it sounds
const DOWN8 = { steps: -7, semitones: -12 }; // sounds an octave higher than written
const DOWN15 = { steps: -14, semitones: -24 }; // sounds two octaves higher

/** In orchestral score order, top to bottom. */
export const INSTRUMENTS: InstrumentDef[] = [
  { id: 'piccolo', name: 'Piccolo', short: 'Picc.', family: 'woodwinds', clefs: ['treble'], transpose: DOWN8 },
  { id: 'flute', name: 'Flute', short: 'Fl.', family: 'woodwinds', clefs: ['treble'] },
  { id: 'oboe', name: 'Oboe', short: 'Ob.', family: 'woodwinds', clefs: ['treble'] },
  { id: 'cor-anglais', name: 'Cor Anglais', short: 'C. A.', family: 'woodwinds', clefs: ['treble'], transpose: P5 },
  { id: 'clarinet', name: 'Clarinet in B♭', short: 'Cl.', family: 'woodwinds', clefs: ['treble'], transpose: M2 },
  { id: 'bass-clarinet', name: 'Bass Clarinet in B♭', short: 'B. Cl.', family: 'woodwinds', clefs: ['treble'], transpose: M9 },
  { id: 'bassoon', name: 'Bassoon', short: 'Bsn.', family: 'woodwinds', clefs: ['bass'] },
  { id: 'contrabassoon', name: 'Contrabassoon', short: 'Cbsn.', family: 'woodwinds', clefs: ['bass'], transpose: UP8 },
  { id: 'horn', name: 'Horn in F', short: 'Hn.', family: 'brass', clefs: ['treble'], transpose: P5 },
  { id: 'trumpet', name: 'Trumpet in B♭', short: 'Tpt.', family: 'brass', clefs: ['treble'], transpose: M2 },
  { id: 'trombone', name: 'Trombone', short: 'Tbn.', family: 'brass', clefs: ['bass'] },
  { id: 'bass-trombone', name: 'Bass Trombone', short: 'B. Tbn.', family: 'brass', clefs: ['bass'] },
  { id: 'tuba', name: 'Tuba', short: 'Tba.', family: 'brass', clefs: ['bass'] },
  { id: 'timpani', name: 'Timpani', short: 'Timp.', family: 'percussion', clefs: ['bass'] },
  { id: 'percussion', name: 'Percussion', short: 'Perc.', family: 'percussion', clefs: ['percussion'], kit: true },
  { id: 'glockenspiel', name: 'Glockenspiel', short: 'Glock.', family: 'percussion', clefs: ['treble'], transpose: DOWN15 },
  { id: 'crotales', name: 'Crotales', short: 'Crot.', family: 'percussion', clefs: ['treble'], transpose: DOWN15 },
  { id: 'xylophone', name: 'Xylophone', short: 'Xyl.', family: 'percussion', clefs: ['treble'], transpose: DOWN8 },
  { id: 'vibraphone', name: 'Vibraphone', short: 'Vib.', family: 'percussion', clefs: ['treble'], pedal: true },
  { id: 'marimba', name: 'Marimba', short: 'Mar.', family: 'percussion', clefs: ['treble', 'bass'], brace: true },
  { id: 'tubular-bells', name: 'Tubular Bells', short: 'T. Bells', family: 'percussion', clefs: ['treble'] },
  { id: 'harp', name: 'Harp', short: 'Hp.', family: 'keyboards', clefs: ['treble', 'bass'], brace: true },
  { id: 'celesta', name: 'Celesta', short: 'Cel.', family: 'keyboards', clefs: ['treble', 'bass'], brace: true, transpose: DOWN8, pedal: true },
  { id: 'grand-piano', name: 'Piano', short: 'Pno.', family: 'keyboards', clefs: ['treble', 'bass'], brace: true, pedal: true },
  { id: 'piano', name: 'Upright Piano', short: 'Pno.', family: 'keyboards', clefs: ['treble', 'bass'], brace: true, pedal: true },
  { id: 'harpsichord', name: 'Harpsichord', short: 'Hpd.', family: 'keyboards', clefs: ['treble', 'bass'], brace: true },
  { id: 'choir', name: 'Choir', short: 'Ch.', family: 'voices', clefs: ['treble', 'bass'] },
  { id: 'violin-solo', name: 'Solo Violin', short: 'Vln.', family: 'strings', clefs: ['treble'] },
  { id: 'viola-solo', name: 'Solo Viola', short: 'Vla.', family: 'strings', clefs: ['alto'] },
  { id: 'cello-solo', name: 'Solo Cello', short: 'Vc.', family: 'strings', clefs: ['bass'] },
  { id: 'violins', name: 'Violins I', short: 'Vln. I', family: 'strings', clefs: ['treble'] },
  { id: 'violins-2', name: 'Violins II', short: 'Vln. II', family: 'strings', clefs: ['treble'] },
  { id: 'violas', name: 'Violas', short: 'Vla.', family: 'strings', clefs: ['alto'] },
  { id: 'cellos', name: 'Cellos', short: 'Vc.', family: 'strings', clefs: ['bass'] },
  { id: 'basses', name: 'Contrabass', short: 'Cb.', family: 'strings', clefs: ['bass'], transpose: UP8 },
];

export const instrumentById = (id: string) => INSTRUMENTS.find((i) => i.id === id)!;
export const scoreOrder = (id: string) => INSTRUMENTS.findIndex((i) => i.id === id);

export const TEMPLATES: { id: string; name: string; parts: (string | [string, string])[] }[] = [
  {
    id: 'orchestra', name: 'Full orchestra',
    parts: ['flute', 'oboe', 'clarinet', 'bassoon', 'horn', 'trumpet', 'trombone', 'tuba', 'timpani', 'percussion', 'harp',
      'violins', 'violins-2', 'violas', 'cellos', 'basses'],
  },
  {
    id: 'chamber', name: 'Chamber orchestra',
    parts: ['flute', 'oboe', 'clarinet', 'bassoon', 'horn', 'trumpet', 'timpani', 'violins', 'violins-2', 'violas', 'cellos', 'basses'],
  },
  { id: 'strings', name: 'String orchestra', parts: ['violins', 'violins-2', 'violas', 'cellos', 'basses'] },
  { id: 'quartet', name: 'String quartet', parts: [['violin-solo', 'Violin I'], ['violin-solo', 'Violin II'], ['viola-solo', 'Viola'], ['cello-solo', 'Cello']] },
  { id: 'winds', name: 'Wind quintet', parts: ['flute', 'oboe', 'clarinet', 'horn', 'bassoon'] },
  { id: 'piano', name: 'Piano', parts: ['grand-piano'] },
  { id: 'empty', name: 'Empty (add instruments later)', parts: [] },
];

// ---------- Percussion kit on a five-line staff ----------

export interface KitSound {
  key: number; // sample kit key
  name: string;
  pos: Pitch; // staff position (read as treble clef)
  head: 'normal' | 'x';
}

const at = (step: Pitch['step'], octave: number): Pitch => ({ step, octave, alter: 0 });

/** Common orchestral percussion layout; the first sound at each position is the default for clicks. */
export const KIT_SOUNDS: KitSound[] = [
  { key: 36, name: 'Bass drum', pos: at('F', 4), head: 'normal' },
  { key: 38, name: 'Snare drum', pos: at('C', 5), head: 'normal' },
  { key: 39, name: 'Snare roll', pos: at('C', 5), head: 'normal' },
  { key: 40, name: 'Snare (snares off)', pos: at('C', 5), head: 'x' },
  { key: 49, name: 'Crash cymbals', pos: at('G', 5), head: 'x' },
  { key: 51, name: 'Suspended cymbal', pos: at('A', 5), head: 'x' },
  { key: 50, name: 'Cymbal swell', pos: at('A', 5), head: 'normal' },
  { key: 46, name: 'Tam-tam', pos: at('D', 4), head: 'normal' },
  { key: 79, name: 'Triangle', pos: at('B', 5), head: 'x' },
  { key: 54, name: 'Tambourine', pos: at('E', 5), head: 'x' },
  { key: 55, name: 'Tambourine roll', pos: at('E', 5), head: 'normal' },
  { key: 82, name: 'Sleigh bells', pos: at('D', 5), head: 'x' },
  { key: 75, name: 'Claves', pos: at('B', 4), head: 'x' },
  { key: 76, name: 'Wood block', pos: at('A', 4), head: 'x' },
  { key: 56, name: 'Cowbell', pos: at('G', 4), head: 'x' },
  { key: 72, name: 'Guiro', pos: at('E', 4), head: 'x' },
  { key: 69, name: 'Ratchet', pos: at('E', 4), head: 'normal' },
  { key: 83, name: 'Bell tree', pos: at('F', 5), head: 'x' },
  { key: 63, name: 'Conga', pos: at('A', 4), head: 'normal' },
];

export const kitSound = (key: number | undefined) => KIT_SOUNDS.find((k) => k.key === key) ?? KIT_SOUNDS[1];
