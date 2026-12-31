import { createHallImpulse } from './reverb';

/** One sample mapping, as written by tools/build_samples.py from the libraries' SFZ patches. */
export interface Region {
  file: string;
  rate: number; // sample rate of the source file (offsets and loop points count at this rate)
  group: number;
  lokey: number;
  hikey: number;
  center: number;
  lovel: number;
  hivel: number;
  volume: number; // dB
  tune: number; // cents
  attack: number;
  release: number;
  hold?: number;
  decay?: number;
  sustain?: number; // 0-1
  vel2attack?: number;
  vel2decay?: number;
  offset?: number; // samples
  offsetRandom?: number;
  delay?: number; // seconds
  delayRandom?: number;
  pan?: number; // -100..100
  ampVeltrack?: number; // 0-1
  oneShot?: boolean;
  loop?: [number, number]; // samples
  filter?: { type: string; cutoff: number; veltrack: number; keytrack: number; keycenter: number };
  vibrato?: { depth: number; freq: number; delay: number; fade: number };
  seqLength?: number;
  seqPosition?: number;
  lorand?: number;
  hirand?: number;
  xfinLo?: number;
  xfinHi?: number;
  xfoutLo?: number;
  xfoutHi?: number;
}

/** One library's patch. An articulation can stack several (e.g. two string sections for a fuller sound). */
export interface Layer {
  source: string;
  regions: Region[];
  gain: number; // dB, from level balancing
}

export interface InstrumentManifest {
  id: string;
  name: string;
  family: string;
  articulations: Record<string, { layers: Layer[] }>;
  /** For unpitched kits: what each key plays. */
  kit?: Record<string, string>;
}

export interface InstrumentInfo {
  id: string;
  name: string;
  family: string;
  articulations: string[];
  /** Lowest and highest MIDI key the sustain samples cover. */
  range?: [number, number];
}

export interface NoteRequest {
  instrument: string;
  articulation?: string;
  key: number; // MIDI note, concert pitch
  velocity: number; // 1-127
  time?: number; // AudioContext time; default now
  duration?: number; // seconds; omit to hold until stop()
  /** Joined to the note before (a slur): start past the sample's attack and fade in, as a player changes note without re-bowing. */
  legato?: boolean;
  /** Fade-out when the note ends, in seconds (instead of the sample's own release). */
  release?: number;
  /** Gain changes while the note sounds: [seconds from its start, gain]. */
  expression?: [number, number][];
  /** The vibraphone's motor: a gentle pulse in volume and pitch. */
  motor?: boolean;
  /**
   * Land the recording's loudest moment this many seconds after `time` (a cymbal
   * swell's climax, at the end of its note): start partway in if its build is
   * longer, or later if shorter.
   */
  peakAt?: number;
}

/**
 * Seconds into a recording where it arrives at its loudest: the first moment its
 * level (smoothed over 250 ms) is within 1.5 dB of the top. A swell often holds
 * its top for a while; its climax is where it gets there.
 */
const peakTimes = new WeakMap<AudioBuffer, number>();
function peakTime(buf: AudioBuffer): number {
  let t = peakTimes.get(buf);
  if (t === undefined) {
    const x = buf.getChannelData(0);
    const step = Math.round(0.05 * buf.sampleRate);
    const power: number[] = [];
    for (let i = 0; i + step <= x.length; i += step) {
      let sum = 0;
      for (let j = i; j < i + step; j++) sum += x[j] * x[j];
      power.push(sum / step);
    }
    const db = power.map((_, i) => {
      const near = power.slice(Math.max(0, i - 2), i + 3);
      return 10 * Math.log10(near.reduce((a, b) => a + b, 0) / near.length + 1e-12);
    });
    const top = Math.max(...db);
    const i = db.findIndex((v) => v >= top - 1.5);
    t = ((i + 0.5) * step) / buf.sampleRate;
    peakTimes.set(buf, t);
  }
  return t;
}

/** Sonatina's legato patches start the joined note this far in (10000 samples at 44.1 kHz), fading in over ATTACK. */
const LEGATO_SKIP = 0.23;
const LEGATO_ATTACK = 0.15;
/** Notes longer than their sample carry on by crossfading back into its steady middle. */
const LOOP_FADE = 0.45;

/**
 * Where to loop a recording that's shorter than the note: inside its longest
 * steady stretch (recordings have bow changes and breaths that dip in level, and
 * end with the player letting go), with the two ends at matching levels.
 * Seconds into the buffer; null if there's no steady stretch long enough.
 */
const loopSpans = new WeakMap<AudioBuffer, [number, number] | null>();
export function steadySpan(buf: AudioBuffer): [number, number] | null {
  if (loopSpans.has(buf)) return loopSpans.get(buf) ?? null;
  const W = 0.05; // window, seconds
  const data = buf.getChannelData(0);
  const step = Math.round(W * buf.sampleRate);
  const db: number[] = [];
  for (let i = 0; i + step <= data.length; i += step) {
    let sum = 0;
    for (let j = i; j < i + step; j++) sum += data[j] * data[j];
    db.push(10 * Math.log10(sum / step + 1e-12));
  }
  let span: [number, number] | null = null;
  const fade = Math.ceil(LOOP_FADE / W);
  if (db.length > fade * 4) {
    const body = db.slice(Math.round(0.4 / W), Math.round(db.length * 0.7)).sort((a, b) => a - b);
    const steady = body[Math.floor(body.length / 2)] ?? -120;
    // Sharp events (a bow change, a breath) stand out from the level around them;
    // a slow swell doesn't, and loops without a seam as long as its ends match.
    // Smoothed over 150 ms first, so vibrato doesn't count.
    const smooth = db.map((_, i) => {
      const near = db.slice(Math.max(0, i - 1), i + 2);
      return near.reduce((x, y) => x + y, 0) / near.length;
    });
    const HALF = Math.round(0.5 / W);
    const local = smooth.map((_, i) => {
      const near = smooth.slice(Math.max(0, i - HALF), i + HALF + 1).sort((x, y) => x - y);
      return near[Math.floor(near.length / 2)];
    });
    const good = (i: number) => Math.abs(smooth[i] - local[i]) < 5 && db[i] > steady - 10 && db[i] < steady + 6;
    // Runs free of them, after the attack and before the player lets go.
    const runs: [number, number][] = [];
    let runStart = -1;
    for (let i = Math.round(0.8 / W); i <= db.length; i++) { // well past the attack
      const ok = i < db.length && good(i);
      if (ok && runStart < 0) runStart = i;
      if (!ok && runStart >= 0) {
        runs.push([runStart, i]);
        runStart = -1;
      }
    }
    // The longest clean run: the fewer the crossfades, the less a held note repeats itself.
    // (The first clean run, if it's nearly as long: everything before the loop's end is
    // heard on the first pass, so a bow change there is better left out.)
    const len = (r: [number, number]) => r[1] - r[0];
    const longest = runs.reduce<[number, number]>((x, r) => (len(r) > len(x) ? r : x), [0, 0]);
    const best = runs.find((r) => r[0] < Math.round(1.5 / W) && len(r) >= len(longest) * 0.6) ?? longest;
    const [a, b] = [best[0] + 1, best[1] - 1]; // a window's margin from each edge
    if (b - a >= fade * 3) {
      // Ends at matching levels: compare what fades in after the start with what fades out before the end.
      const mean = (i: number) => db.slice(i, i + fade).reduce((x, y) => x + y, 0) / fade;
      const third = Math.max(1, Math.floor((b - a) / 8)); // ends near the run's edges: keep the loop long
      let pick: [number, number] = [a, b];
      let cost = Infinity;
      for (let i = a; i < a + third; i++) {
        for (let j = b; j > b - third; j--) {
          const c = Math.abs(mean(i) - mean(j - fade)) - (j - i) * 0.002; // prefer longer loops a little
          if (c < cost) [cost, pick] = [c, [i, j]];
        }
      }
      span = [pick[0] * W, pick[1] * W];
    }
  }
  loopSpans.set(buf, span);
  return span;
}

/** How a recording loops: its span, the crossfade's length, and the crossfade's gain curves. */
interface LoopPlan {
  from: number;
  to: number;
  fade: number;
  fadeIn: Float32Array<ArrayBuffer>;
  fadeOut: Float32Array<ArrayBuffer>;
}
const loopPlans = new WeakMap<AudioBuffer, LoopPlan | null>();

/**
 * Crossfade curves that keep the level steady for two signals this alike
 * (r: their correlation). Two unrelated sounds add in power (an equal-power
 * fade); two moments of the same held note partly add in step, and an
 * equal-power fade would swell in the middle, like a new bow stroke.
 */
function fadeCurves(r: number): [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] {
  const n = 64;
  const fin = new Float32Array(n);
  const fout = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = i / (n - 1);
    const s = 1 / Math.sqrt(a * a + (1 - a) * (1 - a) + 2 * r * a * (1 - a));
    fin[i] = a * s;
    fout[i] = (1 - a) * s;
  }
  return [fin, fout];
}

/**
 * The loop for a recording, from its steady span: the start nudged (by up to
 * 25 ms) so its waveform lines up with the waveform where the loop ends, and
 * crossfade curves fitted to how alike the two ends then are.
 */
export function loopPlan(buf: AudioBuffer): LoopPlan | null {
  if (loopPlans.has(buf)) return loopPlans.get(buf) ?? null;
  const span = steadySpan(buf);
  let plan: LoopPlan | null = null;
  if (span) {
    const sr = buf.sampleRate;
    const x = buf.getChannelData(0);
    const fade = clamp((span[1] - span[0]) * 0.25, LOOP_FADE, 1.2);
    const out0 = Math.round((span[1] - fade) * sr); // where the outgoing copy is when the crossfade starts
    let from = Math.round(span[0] * sr);
    // Line the waves up where both copies are equally loud: the middle of the crossfade.
    const mid = Math.round((fade / 2 - 0.1) * sr);
    const len = Math.round(0.2 * sr);
    const corr = (a: number, b: number, n: number, step: number) => {
      let xy = 0, xx = 0, yy = 0;
      for (let k = 0; k < n; k += step) {
        const u = x[a + k] ?? 0, v = x[b + k] ?? 0;
        xy += u * v; xx += u * u; yy += v * v;
      }
      return xy / Math.sqrt(xx * yy + 1e-20);
    };
    const reach = Math.round(0.025 * sr);
    let bestLag = 0, bestR = -Infinity;
    for (let lag = -reach; lag <= reach; lag++) {
      if (from + lag < 0) continue;
      const r = corr(out0 + mid, from + lag + mid, len, 2);
      if (r > bestR) [bestR, bestLag] = [r, lag];
    }
    from += bestLag;
    // How alike the copies are across the whole crossfade (vibrato drifts them apart).
    const r = clamp(corr(out0, from, Math.round(fade * sr), 4), -0.5, 0.95);
    const [fadeIn, fadeOut] = fadeCurves(r);
    plan = { from: from / sr, to: span[1], fade, fadeIn, fadeOut };
  }
  loopPlans.set(buf, plan);
  return plan;
}

export interface NoteHandle {
  /**
   * Let the note go at a time (now by default). A later call can still bring
   * the end earlier. `cut` stops it the way pausing should: quickly, even
   * notes that would ring on (pizzicato, percussion), and notes not yet begun don't start.
   */
  stop(time?: number, cut?: boolean): void;
}

/** Where each instrument sits on stage: pan (-1 left..1 right), reverb send (farther back = more). */
export const SEATING: Record<string, { pan: number; send: number }> = {
  violins: { pan: -0.6, send: 0.3 },
  'violins-2': { pan: -0.3, send: 0.3 },
  'violin-solo': { pan: -0.25, send: 0.25 },
  'viola-solo': { pan: 0.05, send: 0.25 },
  violas: { pan: 0.15, send: 0.3 },
  'cello-solo': { pan: 0.25, send: 0.27 },
  cellos: { pan: 0.4, send: 0.3 },
  basses: { pan: 0.6, send: 0.35 },
  harp: { pan: -0.65, send: 0.35 },
  celesta: { pan: -0.45, send: 0.38 },
  'grand-piano': { pan: -0.35, send: 0.3 },
  piano: { pan: -0.35, send: 0.3 },
  harpsichord: { pan: -0.2, send: 0.3 },
  piccolo: { pan: -0.3, send: 0.4 },
  flute: { pan: -0.2, send: 0.4 },
  oboe: { pan: 0.1, send: 0.4 },
  'cor-anglais': { pan: 0.15, send: 0.4 },
  clarinet: { pan: -0.1, send: 0.42 },
  'bass-clarinet': { pan: -0.15, send: 0.42 },
  bassoon: { pan: 0.2, send: 0.42 },
  contrabassoon: { pan: 0.25, send: 0.42 },
  horn: { pan: -0.4, send: 0.5 },
  trumpet: { pan: 0.15, send: 0.48 },
  trombone: { pan: 0.35, send: 0.48 },
  'bass-trombone': { pan: 0.42, send: 0.48 },
  tuba: { pan: 0.5, send: 0.48 },
  timpani: { pan: -0.05, send: 0.5 },
  percussion: { pan: 0.2, send: 0.5 },
  glockenspiel: { pan: 0.3, send: 0.45 },
  crotales: { pan: 0.3, send: 0.45 },
  xylophone: { pan: 0.3, send: 0.45 },
  vibraphone: { pan: 0.3, send: 0.45 },
  marimba: { pan: 0.3, send: 0.45 },
  'tubular-bells': { pan: 0.25, send: 0.5 },
  choir: { pan: 0, send: 0.55 },
};

/** Articulations and instruments whose notes ring to their natural end, whatever the written length. */
const ONE_SHOT_ARTICULATIONS = new Set(['staccato', 'pizzicato']);
const ONE_SHOT_INSTRUMENTS = new Set([
  'timpani', 'percussion', 'glockenspiel', 'crotales', 'xylophone', 'marimba', 'tubular-bells', 'harp',
]);
/** Struck or plucked, and let go when the note ends: held longer (as under the pedal), they die away, never loop. */
const DECAYING_INSTRUMENTS = new Set(['grand-piano', 'piano', 'celesta', 'harpsichord', 'vibraphone']);

const dbToGain = (db: number) => Math.pow(10, db / 20);
/** Equal-power crossfade curves, so a crossfade doesn't dip in the middle. */
const EQUAL_POWER_IN = Float32Array.from({ length: 32 }, (_, i) => Math.sin(((i / 31) * Math.PI) / 2));
const EQUAL_POWER_OUT = Float32Array.from({ length: 32 }, (_, i) => Math.cos(((i / 31) * Math.PI) / 2));
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Lowest and highest key an articulation can play (all layers together). */
export function keyRange(m: InstrumentManifest | null, articulation: string): [number, number] {
  const layers = m?.articulations[articulation]?.layers ?? [];
  let lo = 127;
  let hi = 0;
  for (const layer of layers)
    for (const r of layer.regions) {
      lo = Math.min(lo, r.lokey);
      hi = Math.max(hi, r.hikey);
    }
  return lo <= hi ? [lo, hi] : [48, 84];
}

interface Pick {
  region: Region;
  weight: number;
}

interface Voice {
  srcs: AudioBufferSourceNode[];
  gain: GainNode;
  vibrato?: OscillatorNode;
  release: number;
  end: number;
  oneShot: boolean;
}

export class AudioEngine {
  readonly ctx: BaseAudioContext;
  private masterGain: GainNode;
  private reverbIn: GainNode;
  private reverbOut: GainNode;
  private manifests = new Map<string, Promise<InstrumentManifest>>();
  private loadedManifests = new Map<string, InstrumentManifest>();
  private pending = new Map<string, Promise<AudioBuffer>>();
  private buffers = new Map<string, AudioBuffer>();
  private channels = new Map<string, GainNode>();
  private rrCounters = new Map<string, number>();
  private sounding = new Map<string, NoteHandle>();

  /** Pass an OfflineAudioContext to render to a buffer instead of the speakers. */
  constructor(private baseUrl = `${import.meta.env.BASE_URL}samples/`, ctx?: BaseAudioContext) {
    this.ctx = ctx ?? new AudioContext({ latencyHint: 'interactive' });

    const limiter = this.ctx.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.knee.value = 8;
    limiter.ratio.value = 6;
    limiter.attack.value = 0.005;
    limiter.release.value = 0.25;
    limiter.connect(this.ctx.destination);

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = dbToGain(-14);
    this.masterGain.connect(limiter);

    const convolver = this.ctx.createConvolver();
    convolver.buffer = createHallImpulse(this.ctx);
    this.reverbIn = this.ctx.createGain();
    this.reverbOut = this.ctx.createGain();
    this.reverbIn.connect(convolver).connect(this.reverbOut).connect(this.masterGain);
  }

  get now() {
    return this.ctx.currentTime;
  }

  resume() {
    return this.ctx instanceof AudioContext ? this.ctx.resume() : Promise.resolve();
  }

  setMasterVolume(db: number) {
    this.masterGain.gain.setTargetAtTime(dbToGain(db), this.now, 0.05);
  }

  setReverb(amount: number) {
    this.reverbOut.gain.setTargetAtTime(amount, this.now, 0.05);
  }

  async index(): Promise<InstrumentInfo[]> {
    const res = await fetch(this.baseUrl + 'index.json');
    if (!res.ok) throw new Error('Sample index not found: run "npm run samples"');
    return (await res.json()).instruments;
  }

  manifest(id: string): Promise<InstrumentManifest> {
    let p = this.manifests.get(id);
    if (!p) {
      p = fetch(`${this.baseUrl}${id}/manifest.json`).then(async (r) => {
        if (!r.ok) throw new Error(`No samples for ${id}`);
        const m = (await r.json()) as InstrumentManifest;
        this.loadedManifests.set(id, m);
        return m;
      });
      this.manifests.set(id, p);
    }
    return p;
  }

  /**
   * Decode the samples an instrument articulation needs. Pass keys to load
   * only the regions covering those notes (keeps memory down for big scores).
   */
  async load(
    instrument: string,
    articulation = 'sustain',
    keys?: Iterable<number>,
    onProgress?: (done: number, total: number) => void,
  ): Promise<void> {
    const m = await this.manifest(instrument);
    const art = m.articulations[articulation];
    if (!art) throw new Error(`${instrument} has no ${articulation} articulation`);
    const keyList = keys ? [...keys] : null;
    const files = new Set<string>();
    for (const layer of art.layers)
      for (const r of layer.regions)
        if (!keyList || keyList.some((k) => k >= r.lokey - 3 && k <= r.hikey + 3)) files.add(r.file);
    let done = 0;
    await Promise.all(
      [...files].map((f) =>
        this.buffer(`${instrument}/${f}`).then(() => onProgress?.(++done, files.size)),
      ),
    );
  }

  private buffer(path: string): Promise<AudioBuffer> {
    let p = this.pending.get(path);
    if (!p) {
      p = fetch(this.baseUrl + path)
        .then((r) => {
          if (!r.ok) throw new Error(`Missing sample ${path}`);
          return r.arrayBuffer();
        })
        .then((data) => this.ctx.decodeAudioData(data))
        .then((buf) => {
          this.buffers.set(path, buf);
          return buf;
        });
      this.pending.set(path, p);
    }
    return p;
  }

  private channel(instrument: string): GainNode {
    let input = this.channels.get(instrument);
    if (!input) {
      const seat = SEATING[instrument] ?? { pan: 0, send: 0.35 };
      input = this.ctx.createGain();
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = seat.pan;
      const send = this.ctx.createGain();
      send.gain.value = seat.send;
      input.connect(panner);
      panner.connect(this.masterGain);
      panner.connect(send).connect(this.reverbIn);
      this.channels.set(instrument, input);
    }
    return input;
  }

  /**
   * Which regions a note plays, with weights. Follows SFZ rules (key and
   * velocity ranges, round-robin, random) and plays every matching group,
   * since some patches stack groups. Each note plays the one recorded dynamic
   * its velocity falls in (two different takes played together drift in and
   * out of phase: a held note swells and dips as if re-bowed); its loudness
   * still follows the velocity exactly.
   */
  private pick(rrKey: string, regions: Region[], key: number, velocity: number): Pick[] {
    let cands = regions.filter((r) => key >= r.lokey && key <= r.hikey);
    if (!cands.length) {
      // Slightly out of range: stretch the nearest sample a few semitones.
      const dist = (r: Region) => (key < r.lokey ? r.lokey - key : key - r.hikey);
      const best = Math.min(...regions.map(dist));
      if (best > 3) return [];
      cands = regions.filter((r) => dist(r) === best);
    }

    const rr = this.rrCounters.get(rrKey) ?? 0;
    this.rrCounters.set(rrKey, rr + 1);
    const bySeq = cands.filter((r) => !r.seqLength || r.seqPosition === (rr % r.seqLength) + 1);
    if (bySeq.length) cands = bySeq;
    const rand = Math.random();
    const byRand = cands.filter((r) => r.lorand === undefined || (rand >= r.lorand && rand < (r.hirand ?? 1)));
    if (byRand.length) cands = byRand;

    const groups = new Map<number, Region[]>();
    for (const r of cands) {
      const g = groups.get(r.group);
      if (g) g.push(r);
      else groups.set(r.group, [r]);
    }

    const picks: Pick[] = [];
    // A group plays only at velocities it covers (a library can split its dynamics into
    // groups, one each): only if none covers the velocity does each play its nearest layer.
    const inRange = (r: Region) => velocity >= r.lovel && velocity <= r.hivel;
    const anyCovers = cands.some(inRange);
    for (const members of groups.values()) {
      if (anyCovers && !members.some(inRange)) continue;
      const layers = new Map<string, Region>();
      for (const r of members) {
        const id = `${r.lovel}-${r.hivel}`;
        if (!layers.has(id)) layers.set(id, r);
      }
      const sorted = [...layers.values()].sort((a, b) => a.lovel - b.lovel);

      let hits = members.filter((r) => velocity >= r.lovel && velocity <= r.hivel);
      if (!hits.length) {
        // Velocity outside every layer of this group: use the nearest one.
        const near = sorted.reduce((a, b) =>
          Math.min(Math.abs(velocity - a.lovel), Math.abs(velocity - a.hivel)) <=
          Math.min(Math.abs(velocity - b.lovel), Math.abs(velocity - b.hivel)) ? a : b);
        hits = members.filter((r) => r.lovel === near.lovel && r.hivel === near.hivel);
      }
      for (const region of hits) picks.push({ region, weight: 1 });
    }

    // Velocity crossfades written into the patch.
    for (const p of picks) {
      const r = p.region;
      if (r.xfinLo !== undefined && r.xfinHi !== undefined && r.xfinHi > r.xfinLo)
        p.weight *= Math.sqrt(clamp((velocity - r.xfinLo) / (r.xfinHi - r.xfinLo), 0, 1));
      if (r.xfoutLo !== undefined && r.xfoutHi !== undefined && r.xfoutHi > r.xfoutLo)
        p.weight *= Math.sqrt(clamp((r.xfoutHi - velocity) / (r.xfoutHi - r.xfoutLo), 0, 1));
    }
    return picks.filter((p) => p.weight > 0.02);
  }

  private makeFilter(f: NonNullable<Region['filter']>, key: number, velocity: number): AudioNode | null {
    const cents = (f.veltrack * velocity) / 127 + f.keytrack * (key - f.keycenter);
    const fc = clamp(f.cutoff * Math.pow(2, cents / 1200), 30, 20000);
    if (fc >= 18000) return null;
    if (f.type === 'lpf_1p') {
      const a = Math.exp((-2 * Math.PI * fc) / this.ctx.sampleRate);
      return this.ctx.createIIRFilter([1 - a], [1, -a]);
    }
    const bq = this.ctx.createBiquadFilter();
    bq.type = f.type.startsWith('hpf') ? 'highpass' : 'lowpass';
    bq.frequency.value = fc;
    bq.Q.value = 0.707;
    return bq;
  }

  playNote(req: NoteRequest): NoteHandle | null {
    const articulation = req.articulation ?? 'sustain';
    const m = this.loadedManifests.get(req.instrument);
    const art = m?.articulations[articulation];
    if (!art) return null;

    const time = Math.max(req.time ?? this.now, this.now);
    const velocity = clamp(Math.round(req.velocity), 1, 127);
    const v = velocity / 127;
    const forcedOneShot = ONE_SHOT_ARTICULATIONS.has(articulation) || ONE_SHOT_INSTRUMENTS.has(req.instrument);
    const input = this.channel(req.instrument);

    // Volume changes while the note sounds (hairpins), and the vibraphone's motor.
    let dest: AudioNode = input;
    let expr: GainNode | null = null;
    let motorPitch: GainNode | null = null;
    let motorOsc: OscillatorNode | null = null;
    if (req.expression?.length || req.motor) {
      expr = this.ctx.createGain();
      expr.connect(input);
      dest = expr;
      expr.gain.setValueAtTime(1, time);
      for (const [dt, g] of req.expression ?? []) expr.gain.linearRampToValueAtTime(g, time + Math.max(0.01, dt));
      if (req.motor) {
        // Sonatina's vibraphone: about 3 dB of volume and 8 cents of pitch, at the motor's speed.
        motorOsc = this.ctx.createOscillator();
        motorOsc.frequency.value = 5.2;
        const depth = this.ctx.createGain();
        depth.gain.value = 0.3;
        motorOsc.connect(depth).connect(expr.gain);
        motorPitch = this.ctx.createGain();
        motorPitch.gain.value = 8;
        motorOsc.connect(motorPitch);
        motorOsc.start(time);
      }
    }

    // Notes without a filter of their own get brighter as they get louder.
    let brightness: BiquadFilterNode | null = null;
    const voices: Voice[] = [];

    art.layers.forEach((layer, li) => {
      const rrKey = `${req.instrument}/${articulation}/${li}`;
      for (const { region: r, weight } of this.pick(rrKey, layer.regions, req.key, velocity)) {
        const buf = this.buffers.get(`${req.instrument}/${r.file}`);
        if (!buf) continue;
        const rate = Math.pow(2, (req.key - r.center + r.tune / 100) / 12);
        const vt = r.ampVeltrack ?? 1;
        const peak = dbToGain(r.volume + layer.gain) * (1 - vt + vt * Math.pow(v, 1.5)) * weight;
        let t0 = time + (r.delay ?? 0) + Math.random() * (r.delayRandom ?? 0);
        // A swell placed so its climax lands where asked: skip into its build, or wait.
        let skip = 0;
        if (req.peakAt !== undefined) {
          const build = (peakTime(buf) - (r.offset ?? 0) / r.rate) / rate;
          if (build > req.peakAt) skip = (build - req.peakAt) * rate;
          else t0 += req.peakAt - build;
        }
        const legato = !!req.legato && !forcedOneShot && !r.oneShot;
        const attack = legato
          ? Math.max(LEGATO_ATTACK, r.attack)
          : skip > 0
            ? 0.08 // coming in partway through a swell: no click
            : Math.max(0.003, r.attack + (r.vel2attack ?? 0) * v);
        const hold = r.hold ?? 0;
        const decay = Math.max(0, (r.decay ?? 0) + (r.vel2decay ?? 0) * v);
        const sustain = r.sustain ?? 1;

        const gain = this.ctx.createGain();
        gain.gain.setValueAtTime(0, t0);
        gain.gain.linearRampToValueAtTime(peak, t0 + attack);
        if (decay > 0 && sustain < 1) {
          gain.gain.setValueAtTime(peak, t0 + attack + hold);
          gain.gain.setTargetAtTime(peak * sustain, t0 + attack + hold, decay / 5);
        }

        // sources -> [filter] -> gain -> [pan] -> channel
        const filter = r.filter ? this.makeFilter(r.filter, req.key, velocity) : null;
        if (filter) filter.connect(gain);
        else if (!r.filter && !brightness) {
          brightness = this.ctx.createBiquadFilter();
          brightness.type = 'lowpass';
          brightness.frequency.value = 5000 * Math.pow(2, v * 2);
          brightness.Q.value = 0.5;
          brightness.connect(dest);
        }
        const entry: AudioNode = filter ?? gain;
        let tail: AudioNode = gain;
        if (r.pan) {
          const p = this.ctx.createStereoPanner();
          p.pan.value = clamp(r.pan / 100, -1, 1);
          tail = tail.connect(p);
        }
        tail.connect(!r.filter && brightness ? brightness : dest);

        let offset = ((r.offset ?? 0) + Math.random() * (r.offsetRandom ?? 0)) / r.rate;
        if (legato) offset = Math.min(offset + LEGATO_SKIP, buf.duration * 0.4);
        offset += skip;
        offset = Math.min(offset, buf.duration - 0.01);

        const srcs: AudioBufferSourceNode[] = [];
        const source = (at: number, from: number, fadeIn: number, curve = EQUAL_POWER_IN) => {
          const src = this.ctx.createBufferSource();
          src.buffer = buf;
          src.playbackRate.value = rate;
          let node: AudioNode = src;
          if (fadeIn > 0) {
            const xf = this.ctx.createGain();
            xf.gain.setValueAtTime(0, at);
            xf.gain.setValueCurveAtTime(curve, at, fadeIn);
            node = src.connect(xf);
          }
          node.connect(entry);
          src.start(at, from);
          srcs.push(src);
          return { src, node };
        };

        let end = Infinity;
        const first = source(t0, offset, 0);
        if (r.loop) {
          first.src.loop = true;
          first.src.loopStart = r.loop[0] / r.rate;
          first.src.loopEnd = r.loop[1] / r.rate;
        } else {
          end = t0 + (buf.duration - offset) / rate;
          const oneShot = forcedOneShot || !!r.oneShot;
          const need = req.duration !== undefined ? t0 + req.duration + clamp(req.release ?? r.release, 0.05, 4) : 0;
          if (!oneShot && !DECAYING_INSTRUMENTS.has(req.instrument) && need > end - 0.3) {
            // Longer than the recording: keep crossfading back into the steady middle of the sample
            // (past the attack, before the recorded release).
            const span = buf.duration - offset;
            const plan = loopPlan(buf);
            const fits = plan && plan.from > offset;
            const loopFrom = fits ? plan.from : offset + span * 0.3;
            const loopTo = fits ? plan.to : offset + span * 0.75;
            const xf = fits ? plan.fade : LOOP_FADE;
            const fadeIn = fits ? plan.fadeIn : EQUAL_POWER_IN;
            const fadeOut = fits ? plan.fadeOut : EQUAL_POWER_OUT;
            let prev = first;
            let switchAt = t0 + (loopTo - offset) / rate - xf;
            while (switchAt < need) {
              const out = this.ctx.createGain();
              prev.node.disconnect();
              prev.node.connect(out).connect(entry);
              out.gain.setValueAtTime(1, switchAt);
              out.gain.setValueCurveAtTime(fadeOut, switchAt, xf);
              prev.src.stop(switchAt + xf);
              prev = source(switchAt, loopFrom, xf, fadeIn);
              end = switchAt + (buf.duration - loopFrom) / rate;
              switchAt += (loopTo - loopFrom) / rate - xf;
            }
          }
        }
        if (sustain === 0 && decay > 0) end = Math.min(end, t0 + attack + hold + decay * 1.2);
        if (Number.isFinite(end)) srcs[srcs.length - 1].stop(end);

        let vibrato: OscillatorNode | undefined;
        if (r.vibrato) {
          vibrato = this.ctx.createOscillator();
          vibrato.frequency.value = r.vibrato.freq;
          const depth = this.ctx.createGain();
          depth.gain.setValueAtTime(0, t0);
          depth.gain.setValueAtTime(0, t0 + r.vibrato.delay);
          depth.gain.linearRampToValueAtTime(r.vibrato.depth, t0 + r.vibrato.delay + Math.max(0.05, r.vibrato.fade));
          vibrato.connect(depth);
          for (const s of srcs) depth.connect(s.detune);
          vibrato.start(t0);
          if (Number.isFinite(end)) vibrato.stop(end);
        }
        if (motorPitch) for (const s of srcs) motorPitch.connect(s.detune);

        voices.push({
          srcs, gain, vibrato,
          release: clamp(req.release ?? r.release, 0.05, 4),
          end,
          oneShot: forcedOneShot || !!r.oneShot,
        });
      }
    });

    if (!voices.length) {
      (brightness as BiquadFilterNode | null)?.disconnect();
      motorOsc?.stop();
      expr?.disconnect();
      return null;
    }
    if (motorOsc) {
      const last = Math.max(...voices.map((vc) => vc.end));
      motorOsc.stop(Number.isFinite(last) ? last : time + 60);
    }

    let stopAt = Infinity; // when it's let go
    let cutAt = Infinity; // when it's cut short, ringing notes too
    const handle: NoteHandle = {
      stop: (at = this.now, cut = false) => {
        const t = Math.max(at, this.now);
        if (t >= (cut ? cutAt : stopAt)) return; // already ending sooner
        const afterRelease = t >= stopAt; // only what rings on is left to cut
        stopAt = Math.min(stopAt, t);
        if (cut) cutAt = t;
        for (const vc of voices) {
          if (afterRelease && !vc.oneShot) continue;
          if (t <= time) {
            // Not begun yet: it never starts.
            for (const s of vc.srcs) s.stop(time);
            vc.vibrato?.stop(time);
            continue;
          }
          if ((vc.oneShot && !cut) || t >= vc.end) continue;
          const release = cut ? 0.06 : vc.release;
          const g = vc.gain.gain;
          // (Firefox lacks cancelAndHoldAtTime: there, hold the level the note has now.)
          if (typeof g.cancelAndHoldAtTime === 'function') g.cancelAndHoldAtTime(t);
          else {
            g.cancelScheduledValues(t);
            g.setValueAtTime(g.value, t);
          }
          g.setTargetAtTime(0, t, release / 4);
          const off = Math.min(vc.end, t + release * 1.5);
          for (const s of vc.srcs) s.stop(off);
          vc.vibrato?.stop(off);
        }
        if (cut) motorOsc?.stop(Math.max(t, time) + 0.1);
      },
    };

    // A new note on the same key takes over from the one still sounding (as a player would re-strike it).
    const id = `${req.instrument}:${req.key}`;
    this.sounding.get(id)?.stop(time);
    this.sounding.set(id, handle);

    if (req.duration !== undefined) handle.stop(time + req.duration);
    else if (voices.every((vc) => !Number.isFinite(vc.end) && !vc.oneShot)) {
      handle.stop(time + 120); // safety net for looped notes nobody stops
    }
    return handle;
  }
}
