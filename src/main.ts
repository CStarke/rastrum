import { keyRange, type InstrumentInfo, type InstrumentManifest, type NoteHandle } from './audio/engine';
import { DEMO_NOTES, DEMO_TEMPO } from './demo';

import { engine } from './audio/shared';
import './score/editor';

const DYNAMICS: [string, number][] = [
  ['pp', 30], ['p', 46], ['mp', 62], ['mf', 78], ['f', 98], ['ff', 120],
];
const FAMILY_ORDER = ['woodwinds', 'brass', 'percussion', 'keyboards', 'voices', 'strings'];
const ART_LABELS: Record<string, string> = {
  sustain: 'Sustain', 'sustain-nv': 'Sustain (no vibrato)', 'sustain-vib': 'Sustain (vibrato)',
  staccato: 'Staccato', pizzicato: 'Pizzicato', tremolo: 'Tremolo', muted: 'Muted', large: 'Large choir',
};
const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const noteName = (k: number) => `${NOTE_NAMES[k % 12]}${Math.floor(k / 12) - 1}`;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const statusEl = $('status');

let current: InstrumentManifest | null = null;
let articulation = 'sustain';
let velocity = 78;
let octaveShift = 0;
let loadToken = 0;

function setStatus(text: string) {
  statusEl.textContent = text;
}

/** Browsers only allow audio after a user gesture. */
async function ensureAudio() {
  if (engine.ctx.state !== 'running') await engine.resume();
}

// ---------- Instrument list ----------

async function buildInstrumentList() {
  let list: InstrumentInfo[];
  try {
    list = await engine.index();
  } catch (e) {
    setStatus(String(e));
    return;
  }
  const aside = $('instruments');
  for (const family of FAMILY_ORDER) {
    const members = list.filter((i) => i.family === family);
    if (!members.length) continue;
    const h = document.createElement('div');
    h.className = 'gilt-heading';
    h.textContent = family;
    aside.append(h);
    for (const inst of members) {
      const b = document.createElement('button');
      b.textContent = inst.name;
      b.dataset.id = inst.id;
      b.onclick = () => selectInstrument(inst.id);
      aside.append(b);
    }
  }
  selectInstrument('violins');
}

async function selectInstrument(id: string) {
  document.querySelectorAll<HTMLButtonElement>('#instruments button').forEach((b) => b.classList.toggle('active', b.dataset.id === id));
  current = await engine.manifest(id);
  $('inst-name').textContent = current.name;
  if (!current.articulations[articulation]) articulation = 'sustain';
  renderArticulations();
  octaveShift = 0;
  renderKeyboard();
  await loadCurrent();
}

async function loadCurrent() {
  if (!current) return;
  const token = ++loadToken;
  const name = current.name;
  setStatus(`Loading ${name}…`);
  await engine.load(current.id, articulation, undefined, (done, total) => {
    if (token === loadToken) setStatus(`Loading ${name}: ${done}/${total} samples`);
  });
  if (token === loadToken) setStatus(`${name} ready · ${current.kit ? 'Hits' : ART_LABELS[articulation] ?? articulation}`);
}

function renderArticulations() {
  const box = $('articulations');
  box.replaceChildren();
  for (const art of Object.keys(current!.articulations)) {
    const b = document.createElement('button');
    b.textContent = current!.kit ? 'Hits' : ART_LABELS[art] ?? art;
    b.classList.toggle('active', art === articulation);
    b.onclick = () => {
      articulation = art;
      renderArticulations();
      renderKeyboard();
      loadCurrent();
    };
    box.append(b);
  }
}

function renderDynamics() {
  const box = $('dynamics');
  box.replaceChildren();
  for (const [label, vel] of DYNAMICS) {
    const b = document.createElement('button');
    b.textContent = label;
    b.className = 'dyn';
    b.classList.toggle('active', vel === velocity);
    b.onclick = () => {
      velocity = vel;
      renderDynamics();
    };
    box.append(b);
  }
}

// ---------- Keyboard & pads ----------

const keyEls = new Map<number, HTMLElement>();
const held = new Map<number, NoteHandle | null>();

function range(): [number, number] {
  return keyRange(current, articulation);
}

/** Percussion kit pads, grouped the way a percussion section is. */
const KIT_GROUPS: [string, number[]][] = [
  ['Drums', [36, 32, 33, 34, 35, 38, 40, 37, 39, 41]],
  ['Cymbals & gongs', [49, 51, 59, 47, 48, 50, 101, 102, 103, 104, 46, 42]],
  ['Metals', [79, 78, 81, 80, 82, 83, 84, 85, 86, 56, 67, 68, 94]],
  ['Wood & shakers', [54, 53, 55, 75, 72, 69, 70, 71, 76, 77]],
  ['Hand drums', [60, 61, 62, 63, 64, 65]],
  ['Effects', [88]],
];

function renderPads(kit: Record<string, string>) {
  const box = $('keyboard');
  box.className = 'pads';
  for (const [title, keys] of KIT_GROUPS) {
    const present = keys.filter((k) => kit[k]);
    if (!present.length) continue;
    const label = document.createElement('div');
    label.className = 'pad-group';
    label.textContent = title;
    const row = document.createElement('div');
    row.className = 'chips';
    for (const k of present) {
      const pad = document.createElement('button');
      pad.className = 'pad';
      pad.textContent = kit[k];
      pad.addEventListener('pointerdown', (e) => {
        pad.setPointerCapture(e.pointerId);
        noteOn(k);
      });
      pad.addEventListener('pointerup', () => noteOff(k));
      pad.addEventListener('pointercancel', () => noteOff(k));
      keyEls.set(k, pad);
      row.append(pad);
    }
    box.append(label, row);
  }
}

function renderKeyboard() {
  const box = $('keyboard');
  box.replaceChildren();
  keyEls.clear();
  const kit = current?.kit;
  $('kb-title').textContent = kit ? 'Sounds' : 'Keyboard';
  $('kb-hint').hidden = !!kit;
  $('play-scale').textContent = kit ? 'Play a march' : 'Play a scale';
  $('play-dynamics').textContent = kit ? 'pp → ff on the snare' : 'pp → ff on one note';
  if (kit) return renderPads(kit);
  box.className = 'keyboard';

  const [lo, hi] = range();
  const first = Math.max(21, lo - 5);
  const last = Math.min(108, hi + 5);
  const inner = document.createElement('div');
  inner.className = 'keys';
  const isBlack = (k: number) => [1, 3, 6, 8, 10].includes(k % 12);
  let whites = 0;
  for (let k = first; k <= last; k++) if (!isBlack(k)) whites++;
  // Keys widen to fill the space for narrow ranges, and scroll for wide ones.
  const step = Math.max(24, Math.min(40, Math.floor(box.clientWidth / whites)));
  const blackWidth = Math.round(step * 0.62);
  let x = 0;
  for (let k = first; k <= last; k++) {
    const black = isBlack(k);
    const el = document.createElement('div');
    el.className = `key ${black ? 'black' : 'white'}`;
    if (k < lo || k > hi) el.classList.add('out');
    if (black) {
      el.style.left = `${x - blackWidth / 2}px`;
      el.style.width = `${blackWidth}px`;
    } else {
      el.style.left = `${x}px`;
      el.style.width = `${step - 1}px`;
      x += step;
      if (k % 12 === 0) {
        const label = document.createElement('span');
        label.className = 'name';
        label.textContent = noteName(k);
        el.append(label);
      }
    }
    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      noteOn(k);
    });
    el.addEventListener('pointerup', () => noteOff(k));
    el.addEventListener('pointercancel', () => noteOff(k));
    keyEls.set(k, el);
    inner.append(el);
  }
  inner.style.width = `${x}px`;
  box.append(inner);
  // Centre the instrument's range in view.
  const mid = keyEls.get(Math.round((lo + hi) / 2));
  if (mid) box.scrollLeft = mid.offsetLeft - box.clientWidth / 2;
}

async function noteOn(key: number) {
  if (!current || held.has(key)) return;
  await ensureAudio();
  held.set(key, engine.playNote({ instrument: current.id, articulation, key, velocity }));
  keyEls.get(key)?.classList.add('down');
}

function noteOff(key: number) {
  held.get(key)?.stop();
  held.delete(key);
  keyEls.get(key)?.classList.remove('down');
}

// Computer keyboard: home row = white keys from C, row above = black keys.
const KEYMAP: Record<string, number> = {
  a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12, o: 13, l: 14,
};
function baseC() {
  const [lo, hi] = range();
  return Math.floor((lo + hi) / 2 / 12) * 12 + octaveShift * 12;
}
const typedKeys = new Map<string, number>();
const soundsVisible = () => document.body.dataset.view === 'sounds';
window.addEventListener('keydown', (e) => {
  if (!soundsVisible()) return;
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (current?.kit) return;
  if (k === 'z') octaveShift--;
  else if (k === 'x') octaveShift++;
  else if (k in KEYMAP) {
    const note = baseC() + KEYMAP[k];
    typedKeys.set(k, note);
    noteOn(note);
  }
});
window.addEventListener('keyup', (e) => {
  const k = e.key.toLowerCase();
  const note = typedKeys.get(k);
  if (note !== undefined) {
    typedKeys.delete(k);
    noteOff(note);
  }
});

// ---------- Demos ----------

/** For the kit: a short march pattern with a cymbal crash. */
function playKitGroove() {
  const beat = 0.36;
  const t0 = engine.now + 0.1;
  const hit = (key: number, at: number, vel = velocity) =>
    engine.playNote({ instrument: 'percussion', key, velocity: vel + Math.round((Math.random() - 0.5) * 8), time: t0 + at * beat + Math.random() * 0.01 });
  for (let bar = 0; bar < 2; bar++) {
    const b = bar * 4;
    hit(36, b); hit(36, b + 2);
    hit(38, b + 1); hit(38, b + 3); hit(38, b + 3.5, velocity - 20);
  }
  hit(36, 8); hit(49, 8, Math.min(127, velocity + 10));
}

async function playScale() {
  if (!current) return;
  await ensureAudio();
  if (current.kit) return playKitGroove();
  const [lo, hi] = range();
  // Lowest C in range, moved up an octave if there's room (sits in a more natural register).
  let start = Math.ceil(lo / 12) * 12;
  if (start + 24 <= hi) start += 12;
  const steps = [0, 2, 4, 5, 7, 9, 11, 12, 11, 9, 7, 5, 4, 2, 0];
  const beat = 0.42;
  const t0 = engine.now + 0.1;
  steps.forEach((s, i) => {
    const key = start + s;
    if (key > hi) return;
    const last = i === steps.length - 1;
    engine.playNote({
      instrument: current!.id, articulation, key,
      velocity: velocity + Math.round((Math.random() - 0.5) * 6),
      time: t0 + i * beat + Math.random() * 0.012,
      duration: last ? beat * 3 : beat * 1.05,
    });
  });
}

async function playDynamicsRamp() {
  if (!current) return;
  await ensureAudio();
  const [lo, hi] = range();
  const key = current.kit ? 38 : Math.round((lo + hi) / 2);
  const t0 = engine.now + 0.1;
  DYNAMICS.forEach(([, vel], i) => {
    engine.playNote({ instrument: current!.id, articulation, key, velocity: vel, time: t0 + i * 1.1, duration: 0.95 });
  });
}

async function playDemo() {
  await ensureAudio();
  const button = $<HTMLButtonElement>('play-demo');
  button.disabled = true;
  try {
    // Load only the samples the demo uses.
    const needed = new Map<string, Set<number>>();
    for (const n of DEMO_NOTES) {
      const id = `${n.instrument}|${n.articulation}`;
      if (!needed.has(id)) needed.set(id, new Set());
      needed.get(id)!.add(n.key);
    }
    let done = 0;
    button.textContent = 'Loading orchestra…';
    await Promise.all(
      [...needed].map(async ([id, keys]) => {
        const [inst, art] = id.split('|');
        await engine.load(inst, art, keys);
        button.textContent = `Loading orchestra… ${++done}/${needed.size}`;
      }),
    );
    button.textContent = '♪ Playing…';
    const spb = 60 / DEMO_TEMPO;
    const t0 = engine.now + 0.2;
    let end = 0;
    for (const n of DEMO_NOTES) {
      const time = t0 + n.beat * spb + Math.random() * 0.015;
      const duration = n.beats * spb;
      end = Math.max(end, time + duration);
      engine.playNote({
        instrument: n.instrument, articulation: n.articulation, key: n.key,
        velocity: n.velocity + Math.round((Math.random() - 0.5) * 6),
        time, duration,
      });
    }
    await new Promise((r) => setTimeout(r, (end - engine.now + 2.5) * 1000));
  } catch (e) {
    setStatus(String(e));
  } finally {
    button.disabled = false;
    button.textContent = '▶ Play orchestra demo';
  }
}

// ---------- Wire up ----------

$('play-scale').onclick = playScale;
$('play-dynamics').onclick = playDynamicsRamp;
$('play-demo').onclick = playDemo;

/** Groove sliders show the filled part as a gilt line (WebKit needs the fill as a CSS variable). */
function bindSlider(id: string, apply: (value: number) => void) {
  const input = $<HTMLInputElement>(id);
  const update = () => {
    const min = Number(input.min), max = Number(input.max), value = Number(input.value);
    input.style.setProperty('--fill', `${((value - min) / (max - min)) * 100}%`);
  };
  input.oninput = () => {
    update();
    apply(Number(input.value));
  };
  update();
}
bindSlider('reverb', (v) => engine.setReverb(v));
bindSlider('volume', (v) => engine.setMasterVolume(v));

renderDynamics();
buildInstrumentList();

let resizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(renderKeyboard, 150);
});
