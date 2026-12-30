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
}

/** Sonatina's legato patches start the joined note this far in (10000 samples at 44.1 kHz), fading in over ATTACK. */
const LEGATO_SKIP = 0.23;
const LEGATO_ATTACK = 0.15;
/** Notes longer than their sample carry on by crossfading back into its steady middle. */
const LOOP_FADE = 0.45;

export interface NoteHandle {
  stop(time?: number): void;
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
/** Short articulations are not blended between dynamic layers (it would double the attack). */
const NO_CROSSFADE = new Set(['staccato', 'pizzicato']);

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
   * since some patches stack groups. Sustained notes also blend between the
   * two nearest recorded dynamics within a group.
   */
  private pick(rrKey: string, regions: Region[], key: number, velocity: number, blend: boolean): Pick[] {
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
    for (const members of groups.values()) {
      const layers = new Map<string, Region>();
      for (const r of members) {
        const id = `${r.lovel}-${r.hivel}`;
        if (!layers.has(id)) layers.set(id, r);
      }
      const sorted = [...layers.values()].sort((a, b) => a.lovel - b.lovel);

      if (blend && sorted.length > 1) {
        const centers = sorted.map((r) => (r.lovel + r.hivel) / 2);
        const last = sorted.length - 1;
        if (velocity <= centers[0]) picks.push({ region: sorted[0], weight: 1 });
        else if (velocity >= centers[last]) picks.push({ region: sorted[last], weight: 1 });
        else {
          let i = 0;
          while (velocity > centers[i + 1]) i++;
          const t = (velocity - centers[i]) / (centers[i + 1] - centers[i]);
          picks.push({ region: sorted[i], weight: Math.cos((t * Math.PI) / 2) });
          picks.push({ region: sorted[i + 1], weight: Math.sin((t * Math.PI) / 2) });
        }
        continue;
      }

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
    const blend = !NO_CROSSFADE.has(articulation);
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
      for (const { region: r, weight } of this.pick(rrKey, layer.regions, req.key, velocity, blend)) {
        const buf = this.buffers.get(`${req.instrument}/${r.file}`);
        if (!buf) continue;
        const rate = Math.pow(2, (req.key - r.center + r.tune / 100) / 12);
        const vt = r.ampVeltrack ?? 1;
        const peak = dbToGain(r.volume + layer.gain) * (1 - vt + vt * Math.pow(v, 1.5)) * weight;
        const t0 = time + (r.delay ?? 0) + Math.random() * (r.delayRandom ?? 0);
        const legato = !!req.legato && !forcedOneShot && !r.oneShot;
        const attack = legato
          ? Math.max(LEGATO_ATTACK, r.attack)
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
        offset = Math.min(offset, buf.duration - 0.01);

        const srcs: AudioBufferSourceNode[] = [];
        const source = (at: number, from: number, fadeIn: number) => {
          const src = this.ctx.createBufferSource();
          src.buffer = buf;
          src.playbackRate.value = rate;
          let node: AudioNode = src;
          if (fadeIn > 0) {
            const xf = this.ctx.createGain();
            xf.gain.setValueAtTime(0, at);
            xf.gain.setValueCurveAtTime(EQUAL_POWER_IN, at, fadeIn);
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
          if (!oneShot && need > end - 0.3) {
            // Longer than the recording: keep crossfading back into the steady middle of the sample
            // (past the attack, before the recorded release).
            const span = buf.duration - offset;
            const loopFrom = offset + span * 0.3;
            const loopTo = offset + span * 0.75;
            let prev = first;
            let switchAt = t0 + (loopTo - offset) / rate - LOOP_FADE;
            while (switchAt < need) {
              const out = this.ctx.createGain();
              prev.node.disconnect();
              prev.node.connect(out).connect(entry);
              out.gain.setValueAtTime(1, switchAt);
              out.gain.setValueCurveAtTime(EQUAL_POWER_OUT, switchAt, LOOP_FADE);
              prev.src.stop(switchAt + LOOP_FADE);
              prev = source(switchAt, loopFrom, LOOP_FADE);
              end = switchAt + (buf.duration - loopFrom) / rate;
              switchAt += (loopTo - loopFrom) / rate - LOOP_FADE;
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

    let stopped = false;
    const handle: NoteHandle = {
      stop: (at = this.now) => {
        if (stopped) return;
        stopped = true;
        const t = Math.max(at, time + 0.01, this.now);
        for (const vc of voices) {
          if (vc.oneShot || t >= vc.end) continue;
          const g = vc.gain.gain;
          if ('cancelAndHoldAtTime' in g) g.cancelAndHoldAtTime(t);
          g.setTargetAtTime(0, t, vc.release / 4);
          const off = Math.min(vc.end, t + vc.release * 1.5);
          for (const s of vc.srcs) s.stop(off);
          vc.vibrato?.stop(off);
        }
      },
    };

    // A new note on the same key takes over from the one still sounding (as a player would re-strike it).
    const id = `${req.instrument}:${req.key}`;
    this.sounding.get(id)?.stop(time);
    this.sounding.set(id, handle);

    if (req.duration !== undefined) handle.stop(time + req.duration);
    else if (voices.every((vc) => !Number.isFinite(vc.end) && !vc.oneShot)) {
      // Safety net for looped notes nobody stops.
      handle.stop(time + 120);
      stopped = false;
    }
    return handle;
  }
}
