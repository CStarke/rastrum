/**
 * Generates a stereo concert-hall impulse response for a ConvolverNode.
 * Decorrelated noise with exponential decay, high frequencies dying faster
 * than lows (air absorption), a short build-up and a few early reflections.
 */
export function createHallImpulse(
  ctx: BaseAudioContext,
  { seconds = 3.2, rt60 = 2.2, predelay = 0.018 } = {},
): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * seconds);
  const buf = ctx.createBuffer(2, len, sr);
  const pre = Math.floor(predelay * sr);

  // Early reflections (seconds, gain), slightly different per ear.
  const early: [number, number][][] = [
    [[0.007, 0.55], [0.019, 0.38], [0.031, 0.3], [0.047, 0.22], [0.063, 0.16]],
    [[0.011, 0.5], [0.023, 0.4], [0.037, 0.27], [0.052, 0.2], [0.071, 0.15]],
  ];

  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    let lp = 0;
    let lp2 = 0;
    for (let i = pre; i < len; i++) {
      const t = (i - pre) / sr;
      const env = Math.exp((-6.91 * t) / rt60);
      const fc = 2200 + 9000 * Math.exp(-t / 0.5);
      const a = Math.exp((-2 * Math.PI * fc) / sr);
      const noise = Math.random() * 2 - 1;
      lp = (1 - a) * noise + a * lp;
      lp2 = (1 - a) * lp + a * lp2;
      const build = Math.min(1, t / 0.08);
      data[i] = lp2 * env * build * 3;
    }
    for (const [time, gain] of early[ch]) {
      const idx = pre + Math.floor(time * sr);
      if (idx < len) data[idx] += gain * (Math.random() < 0.5 ? -1 : 1);
    }
  }
  return buf;
}
