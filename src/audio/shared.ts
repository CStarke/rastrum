import { AudioEngine } from './engine';

/** One audio engine (and one AudioContext) for the whole app. */
export const engine = new AudioEngine();
