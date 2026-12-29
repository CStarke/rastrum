/** A short chorale in D major to hear the orchestra together. Pitches are concert MIDI notes (percussion: kit keys). */
export interface DemoNote {
  instrument: string;
  articulation: string;
  key: number;
  beat: number; // start, in quarter notes from 0
  beats: number; // length
  velocity: number;
}

export const DEMO_TEMPO = 72;

// Dynamics swell over the phrase: mp → f.
const swell = [62, 70, 82, 96, 108];

const notes: DemoNote[] = [];
const add = (instrument: string, articulation: string, bar: number, beatInBar: number, beats: number, key: number, velocity = swell[bar]) =>
  notes.push({ instrument, articulation, key, beat: bar * 4 + beatInBar, beats, velocity });

/** Whole-bar sustained line: one note per bar (the last bar holds 6 beats, a fermata). */
const line = (instrument: string, keys: (number | null)[], from = 0) =>
  keys.forEach((k, i) => {
    const bar = from + i;
    if (k !== null) add(instrument, 'sustain', bar, 0, bar === 4 ? 6 : 4, k);
  });

// Chords: D | Bm | G | A | D
// Violins: the melody.
const melody: [number, number, number][] = [
  [0, 0, 78], [0, 1, 76], [0, 2, 74], [0, 3, 78],
  [1, 0, 83], [1, 1, 81], [1, 2, 78], [1, 3, 74],
  [2, 0, 79], [2, 1, 78], [2, 2, 76], [2, 3, 74],
];
for (const [bar, beat, key] of melody) add('violins', 'sustain', bar, beat, 1.05, key);
add('violins', 'sustain', 3, 0, 2, 76);
add('violins', 'sustain', 3, 2, 2, 73);
add('violins', 'sustain', 4, 0, 6, 74);

// Flute doubles the melody an octave up from bar 3.
for (const [bar, beat, key] of melody.filter(([b]) => b === 2)) add('flute', 'sustain', bar, beat, 1.05, key + 12);
add('flute', 'sustain', 3, 0, 2, 88);
add('flute', 'sustain', 3, 2, 2, 85);
add('flute', 'sustain', 4, 0, 6, 86);

line('violins-2', [69, 71, 71, 69, 69]);
line('violas', [57, 59, 59, 57, 57]);
line('cellos', [50, 47, 43, 45, 50]);
line('basses', [38, 35, 31, 33, 38]);

line('oboe', [69, 71, 71, 69, 69]);
line('clarinet', [66, 66, 67, 64, 66]);
line('bassoon', [50, 50, 47, 49, 50]);

// Brass join for the climax.
line('horn', [62, 64, 66], 2);
line('trombone', [57, 57], 3);
add('trumpet', 'sustain', 4, 0, 6, 69);
add('tuba', 'sustain', 4, 0, 6, 38);

// Harp arpeggios in the first two bars (eighth notes).
[50, 57, 62, 66, 69, 74, 78, 81].forEach((k, i) => add('harp', 'sustain', 0, i / 2, 0.5, k, 70));
[47, 54, 59, 62, 66, 71, 74, 78].forEach((k, i) => add('harp', 'sustain', 1, i / 2, 0.5, k, 74));

// Pizzicato cellos & basses pulse under bar 2.
[0, 1, 2, 3].forEach((b) => add('basses', 'pizzicato', 2, b, 1, 43, 80));

// Timpani: dominant then tonic.
add('timpani', 'sustain', 3, 0, 1, 45, 88);
add('timpani', 'sustain', 3, 3.5, 0.5, 45, 70);
add('timpani', 'sustain', 4, 0, 1, 50, 110);

// Bass drum and crash cymbals mark the arrival.
add('percussion', 'sustain', 4, 0, 1, 36, 96);
add('percussion', 'sustain', 4, 0, 1, 49, 92);

export const DEMO_NOTES = notes;
