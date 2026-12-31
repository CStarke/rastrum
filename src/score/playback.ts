import { eventTicks, measureTicks, midiOf, tempoAt, type Dynamic, type Event, type Score } from './model';
import { instrumentById } from './instruments';

export const DYNAMIC_VELOCITY: Record<Dynamic, number> = {
  ppp: 20, pp: 32, p: 48, mp: 64, mf: 80, f: 96, ff: 110, fff: 122, sfz: 118, fp: 104,
};

export interface ScheduledNote {
  part: number;
  instrument: string;
  articulation: string;
  key: number;
  velocity: number;
  time: number; // seconds from the start point
  duration: number;
  /** Joined to the note before it under a slur: no new attack. */
  legato?: boolean;
  /** How quickly the note fades when it ends (seconds); short when it hands over to a legato note. */
  release?: number;
  /** Volume changes while the note sounds (hairpins, fp, sfz): [seconds from its start, gain]. */
  expression?: [number, number][];
  /** The vibraphone's motor is running. */
  motor?: boolean;
  /** A cymbal swell: seconds after `time` at which the recording's climax should land (the end of the note). */
  peakAt?: number;
}

export interface Timeline {
  notes: ScheduledNote[];
  /** Seconds at which each measure (from the start point) begins. */
  measureTimes: number[];
  length: number;
  /** Where the music is at a time from the start point. */
  at(seconds: number): { measure: number; tick: number };
}

/** Families that sustain a note under the bow or breath, so slurred notes can join without a new attack. */
const SUSTAINING = new Set(['strings', 'woodwinds', 'brass', 'voices']);
const LEGATO_ARTICULATIONS = new Set(['sustain', 'sustain-nv', 'sustain-vib', 'muted']);
/** How long slurred notes overlap, and how fast the earlier one fades under the next. */
const LEGATO_OVERLAP = 0.06;
const LEGATO_RELEASE = 0.3;
/**
 * The kit's cymbal swell (the sound written in a score) and the three
 * recordings it plays: each key's seconds from its start to its climax.
 * A swell climaxes where its note ends, played with the one that fits best.
 */
const SWELL = 50;
const SWELLS: [key: number, peak: number][] = [[47, 1.25], [48, 3.5], [50, 7]];
/** A rolled chord: seconds between its notes, at most, and the share of the chord's length the roll can take. */
const ROLL_STEP = 0.055;
const ROLL_SHARE = 0.4;

/** A staff's loudness over time, from its dynamics and hairpins. */
class Envelope {
  /** [tick, velocity, ramp]: ramp means the level moves smoothly from the point before to this one. */
  private points: [number, number, boolean][] = [[0, 80, false]];
  private sorted = true;

  set(tick: number, v: number) {
    this.points.push([tick, v, false]);
    this.sorted = false;
  }
  ramp(from: number, to: number, v: number) {
    this.points.push([from, this.at(from), false], [to, v, true]);
    this.sorted = false;
  }
  private sort() {
    if (!this.sorted) this.points.sort((a, b) => a[0] - b[0]); // stable: a ramp's end stays before a mark at the same tick
    this.sorted = true;
  }
  at(tick: number): number {
    this.sort();
    let v = this.points[0][1];
    for (let i = 1; i < this.points.length; i++) {
      const [t, pv, ramp] = this.points[i];
      if (t <= tick) v = pv;
      else {
        if (ramp) {
          const [t0, v0] = this.points[i - 1];
          return v0 + ((pv - v0) * (tick - t0)) / Math.max(1, t - t0);
        }
        break;
      }
    }
    return v;
  }
  /** Ticks where the level turns, between two ticks. */
  turns(from: number, to: number): number[] {
    this.sort();
    return this.points.filter(([t]) => t > from && t < to).map(([t]) => t);
  }
}

interface Placed {
  e: Event;
  at: number; // absolute tick
  len: number;
}

/**
 * Turn the score into timed notes. `available` lists each instrument's
 * articulations so markings fall back to plain sustain where there's no sample.
 */
export function buildTimeline(score: Score, available: Record<string, string[]>, fromMeasure = 0): Timeline {
  // The tempo map: where each bar starts, in ticks and in seconds.
  const starts: number[] = [];
  const secs: number[] = [];
  const spt: number[] = [];
  let tick = 0;
  let sec = 0;
  for (let m = 0; m <= score.measures; m++) {
    starts.push(tick);
    secs.push(sec);
    spt.push(60 / (tempoAt(score, Math.min(m, score.measures - 1)) * 480));
    if (m < score.measures) {
      const len = measureTicks(score, m);
      tick += len;
      sec += len * spt[m];
    }
  }
  const barOf = (abs: number) => {
    let lo = 0;
    let hi = score.measures;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= abs) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const secAt = (abs: number) => {
    const m = barOf(abs);
    return secs[m] + (abs - starts[m]) * spt[m];
  };
  const origin = starts[fromMeasure];
  const t0 = secs[fromMeasure];

  const notes: ScheduledNote[] = [];
  const has = (inst: string, art: string) => (available[inst] ?? ['sustain']).includes(art);

  score.parts.forEach((part, pi) => {
    const def = instrumentById(part.instrument);
    const sustaining = SUSTAINING.has(def.family) && !def.kit;
    // The sustain pedal, down from the start of one event to the end of another, on any of the part's staves.
    const pedals: [down: number, up: number][] = [];
    if (def.pedal) {
      for (const measures of part.staves) {
        let down: number | null = null;
        measures.forEach((evs, m) => {
          let t = starts[m];
          for (const e of evs) {
            if (e.pedal) down = t;
            t += eventTicks(e);
            if (e.pedalEnd && down !== null) {
              pedals.push([down, t]);
              down = null;
            }
          }
        });
      }
    }
    // Marked on both staves, overlapping pedals are one pedal (one that starts as another ends is a change).
    pedals.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < pedals.length; i++) {
      if (pedals[i][0] < pedals[i - 1][1]) {
        pedals[i - 1][1] = Math.max(pedals[i - 1][1], pedals[i][1]);
        pedals.splice(i--, 1);
      }
    }
    for (const measures of part.staves) {
      // Every event on the staff, in order.
      const walk: Placed[] = [];
      measures.forEach((evs, m) => {
        let t = starts[m];
        for (const e of evs) {
          const len = eventTicks(e);
          walk.push({ e, at: t, len });
          t += len;
        }
      });

      // 1. Loudness: dynamics set it; hairpins move it to the next dynamic (or two steps on).
      const env = new Envelope();
      const accentAt = new Map<number, { onset: number; settle: number }>(); // sfz and fp
      let level = 80;
      walk.forEach(({ e, at }, i) => {
        if (e.dynamic === 'sfz') accentAt.set(at, { onset: 118, settle: level });
        else if (e.dynamic === 'fp') {
          accentAt.set(at, { onset: 104, settle: 48 });
          level = 48;
          env.set(at, level);
        } else if (e.dynamic) {
          level = DYNAMIC_VELOCITY[e.dynamic];
          env.set(at, level);
        }
        if (e.hairpin) {
          let j = i + 1;
          while (j < walk.length && !walk[j].e.hairpinEnd) j++;
          if (j >= walk.length) return;
          const end = walk[j];
          const target = [end.e.dynamic, walk[j + 1]?.e.dynamic].find((d) => d && d !== 'sfz' && d !== 'fp');
          const v = target
            ? DYNAMIC_VELOCITY[target]
            : Math.max(16, Math.min(122, level + (e.hairpin === 'cresc' ? 28 : -28)));
          env.ramp(at, end.at, v);
          level = v;
          if (!target) env.set(end.at, v);
        }
      });

      // 2. Slurs: which events join to the next one.
      const slurred = new Set<Event>(); // under a slur, joined to the note after
      const joined = new Set<Event>(); // under a slur, joined from the note before
      let open = -1;
      walk.forEach(({ e }, i) => {
        if (e.slurEnd && open >= 0) {
          for (let k = open; k < i; k++) {
            if (walk[k].e.rest || walk[k + 1].e.rest) continue;
            slurred.add(walk[k].e);
            joined.add(walk[k + 1].e);
          }
          open = -1;
        }
        if (e.slurStart) open = i;
      });

      // 3. The notes.
      let technique: 'sustain' | 'pizzicato' | 'tremolo' = 'sustain';
      let muted = false;
      let motor = false;
      type Open = ScheduledNote & {
        startTick: number; endTick: number; lastLen: number; gate: number; connect: boolean; sustained: boolean;
        /** In a rolled chord: its place from the bottom, and how many notes roll. */
        roll?: [index: number, count: number];
      };
      let sounding = new Map<number, Open>(); // tied notes still sounding
      const all: Open[] = [];
      for (const { e, at, len } of walk) {
        if (e.technique === 'pizz.') technique = 'pizzicato';
        if (e.technique === 'arco' || e.technique === 'ord.') technique = 'sustain';
        if (e.technique === 'trem.') technique = 'tremolo';
        if (e.technique === 'con sord.') muted = true;
        if (e.technique === 'senza sord.') muted = false;
        if (e.technique === 'motor on') motor = true;
        if (e.technique === 'motor off') motor = false;
        if (e.rest) {
          sounding.clear();
          continue;
        }
        const arts = e.articulations ?? [];
        const accent = accentAt.get(at);
        let vel = accent?.onset ?? env.at(at);
        if (arts.includes('accent')) vel += 16;
        if (arts.includes('marcato')) vel += 24;
        vel = Math.round(Math.max(8, Math.min(127, vel + (Math.random() - 0.5) * 6)));

        let articulation = 'sustain';
        let gate = 0.94;
        if (technique === 'pizzicato' && has(part.instrument, 'pizzicato')) articulation = 'pizzicato';
        else if (technique === 'tremolo' && has(part.instrument, 'tremolo')) articulation = 'tremolo';
        else if (muted && has(part.instrument, 'muted')) articulation = 'muted';
        if (arts.includes('staccato')) {
          if (articulation === 'sustain' && has(part.instrument, 'staccato')) articulation = 'staccato';
          gate = 0.5;
        }
        if (arts.includes('tenuto')) gate = 1;
        const canJoin = LEGATO_ARTICULATIONS.has(articulation) && !arts.includes('staccato');
        const connect = slurred.has(e) && !arts.includes('staccato');
        if (connect) gate = 1;

        const still = new Map<number, Open>();
        const here = new Map<number, Open>(); // what each pitch of this note is sounding as
        for (const h of e.notes) {
          const key = def.kit ? h.sound ?? 38 : midiOf(h.pitch);
          const prev = sounding.get(key);
          if (prev && prev.endTick === at) {
            // Continuation of a tie, or the same pitch slurred on: the note already sounding carries on.
            prev.endTick = at + len;
            prev.lastLen = len;
            prev.gate = gate;
            prev.connect = connect;
            here.set(key, prev);
            if (h.tie) still.set(key, prev);
            continue;
          }
          const n: Open = {
            part: pi, instrument: part.instrument, articulation, key, velocity: vel, time: 0, duration: 0,
            startTick: at, endTick: at + len, lastLen: len, gate, connect,
            sustained: sustaining && canJoin,
            legato: joined.has(e) && sustaining && canJoin,
            motor: motor && part.instrument === 'vibraphone' ? true : undefined,
          };
          all.push(n);
          here.set(key, n);
          if (h.tie) still.set(key, n);
        }
        // Under a slur, a pitch that comes again in the next note isn't played afresh: it carries on.
        if (connect && sustaining && canJoin) {
          for (const [key, n] of here) if (!still.has(key)) still.set(key, n);
        }
        // A rolled chord: its new notes, from the lowest up, each a little after the one below.
        if (e.arpeggio && !def.kit) {
          const fresh = [...here.values()].filter((n) => n.startTick === at).sort((a, b) => a.key - b.key);
          if (fresh.length > 1) fresh.forEach((n, i) => (n.roll = [i, fresh.length]));
        }
        sounding = still;
      }

      // Under the pedal, a note let go while it's down rings on until it comes up
      // (unless the same key is struck again first, which stops the string).
      if (pedals.length) {
        const held = new Set<Open>();
        for (const n of all) {
          const up = pedals.find(([d, u]) => n.endTick > d && n.endTick < u)?.[1];
          if (up === undefined) continue;
          n.endTick = up;
          n.gate = 1;
          held.add(n);
        }
        const byKey = new Map<number, Open[]>();
        for (const n of all) byKey.set(n.key, [...(byKey.get(n.key) ?? []), n]);
        for (const list of byKey.values()) {
          list.sort((a, b) => a.startTick - b.startTick);
          for (let i = 1; i < list.length; i++) {
            const prev = list[i - 1];
            if (held.has(prev) && prev.endTick > list[i].startTick) prev.endTick = Math.max(list[i].startTick, prev.startTick + 1);
          }
        }
      }

      // 4. Timing, and loudness changes while each note sounds.
      for (const n of all) {
        if (n.startTick < origin) continue; // before the start point
        const start = secAt(n.startTick);
        const whole = secAt(n.endTick) - start;
        if (def.kit && n.key === SWELL) {
          // The build that's nearest the note's length, so least is cut off or waited for.
          const fit = (peak: number) => Math.abs(Math.log(peak / whole));
          n.key = SWELLS.reduce((a, b) => (fit(b[1]) < fit(a[1]) ? b : a))[0];
          n.peakAt = whole;
        }
        const last = secAt(n.endTick) - secAt(n.endTick - n.lastLen);
        n.time = start - t0 + (Math.random() - 0.5) * 0.008;
        n.duration = whole - last * (1 - n.gate);
        if (n.roll) {
          // Later notes of the roll come in after the first, and all end together.
          const delay = n.roll[0] * Math.min(ROLL_STEP, (whole * ROLL_SHARE) / (n.roll[1] - 1));
          n.time += delay;
          n.duration = Math.max(0.05, n.duration - delay);
        }
        if (n.connect) {
          n.duration = whole + LEGATO_OVERLAP;
          n.release = LEGATO_RELEASE;
        }
        if (n.sustained || n.motor) {
          // Gain follows the loudness curve (louder samples are about v^1.5 stronger).
          const accent = accentAt.get(n.startTick);
          const base = accent?.onset ?? env.at(n.startTick);
          const ratio = (v: number) => Math.max(0.05, Math.min(4, Math.pow(v / base, 1.5)));
          const pts: [number, number][] = [];
          if (accent) pts.push([0.04, 1], [accent.onset > 110 ? 0.35 : 0.14, ratio(env.at(n.startTick))]);
          for (const t of env.turns(n.startTick, n.endTick)) pts.push([secAt(t) - start, ratio(env.at(t))]);
          const endLevel = ratio(env.at(n.endTick));
          if (pts.length || Math.abs(endLevel - 1) > 0.01) pts.push([whole, endLevel]);
          if (pts.some(([, g]) => Math.abs(g - 1) > 0.01)) n.expression = pts.sort((a, b) => a[0] - b[0]);
        }
        const { startTick: _s, endTick: _e, lastLen: _l, gate: _g, connect: _c, sustained: _u, roll: _r, ...note } = n;
        notes.push(note);
      }
    }
  });

  notes.sort((a, b) => a.time - b.time);
  const measureTimes: number[] = [];
  for (let m = fromMeasure; m <= score.measures; m++) measureTimes.push(secs[m] - t0);
  return {
    notes,
    measureTimes,
    length: secs[score.measures] - t0,
    at(seconds: number) {
      const s = seconds + t0;
      let m = fromMeasure;
      while (m + 1 < score.measures && secs[m + 1] <= s) m++;
      return { measure: m, tick: Math.max(0, (s - secs[m]) / spt[m]) };
    },
  };
}
