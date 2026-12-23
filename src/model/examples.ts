// Built-in example patches. Each shows off one feature or combination and
// carries a few labelled morph presets. They are plain data, so writing a new
// one is just adding an entry to EXAMPLES.

import type { Patch, Preset } from './patch'
import { spec } from './specs'

type Params = Record<string, number>

export interface Example {
  id: string
  title: string
  /** Shown in the sidebar: what the patch shows and what to try. */
  notes: string
  /** Modules by a short key used in `cables` and `presets`. */
  nodes: Record<string, { type: string; x: number; y: number; params?: Params }>
  /** [from, to, input port (default 0)]. `from` is a module's key, or `key.output` for another output than the first. */
  cables: [string, string, number?][]
  /** Modulation routes: [source (as in `cables`), target, target param, depth (-1..1)]. */
  mods?: [string, string, string, number][]
  /** Overrides of the modules' base params. A preset leaves everything else at the base. */
  presets: { label: string; x: number; y: number; set: Record<string, Params> }[]
  /** Where the morph cursor starts; defaults to the first preset. */
  cursor?: { x: number; y: number }
}

// Option params are indices.
const WAVE = { sine: 0, triangle: 1, saw: 2, square: 3 }
const MODE = { lowpass: 0, highpass: 1, bandpass: 2, notch: 3 }
const SHAPE = { sine: 0, triangle: 1, rampUp: 2, rampDown: 3, square: 4 }
const CHORD = { octaves: 0, fifths: 1, major: 2, minor: 3, sus4: 4, seventh: 5, cluster: 6 }
const VOICE = { kick: 0, snare: 1, hat: 2, clap: 3, metal: 4 }
const DIV = { quarter: 0, eighth: 1, sixteenth: 2 }

/** Sequencer step params: values (0..1) and which steps play. */
function steps(values: number[], on: (0 | 1)[]): Params {
  const p: Params = {}
  values.forEach((v, i) => (p[`v${i + 1}`] = v))
  on.forEach((g, i) => (p[`g${i + 1}`] = g))
  return p
}
/** A Euclidean rhythm on a 16-step sequencer (length is an option index: 15 = 16 steps). */
const euclid = (hits: number, rotate = 0): Params => ({ length: 15, mode: 1, hits, rotate })
/** Pitch on a 0..1 step value when the step's modulation spans `span` semitones. */
const semis = (list: number[], span: number) => list.map((n) => n / span)
/** Modulation depth for a 0..1 value to move a param over `span` semitones, given the param's range. */
const depthFor = (span: number, min: number, max: number) => (span / 12) * Math.log(2) / Math.log(max / min)

// Column and row positions on the canvas.
const C = [30, 260, 490, 720, 950, 1180]
const R = [30, 400]

export const EXAMPLES: Example[] = [
  {
    id: 'starter',
    title: 'Starter',
    notes:
      'A tone, filtered, granulated and echoed. Drag the morph cursor from "calm" to "stretched": grain size, density, pitch jitter, filter and delay all move together.',
    nodes: {
      tone: { type: 'tone', x: C[0], y: R[0], params: { freq: 110, gain: 0.25 } },
      filter: { type: 'filter', x: C[1], y: R[0], params: { cutoff: 900, q: 4 } },
      gran: { type: 'granulator', x: C[2], y: R[0], params: { density: 30, jitter: 3 } },
      delay: { type: 'delay', x: C[3], y: R[0] },
      out: { type: 'output', x: C[4], y: R[0] },
    },
    cables: [['tone', 'filter'], ['filter', 'gran'], ['gran', 'delay'], ['delay', 'out']],
    presets: [
      { label: 'calm', x: 0.25, y: 0.3, set: {} },
      {
        label: 'stretched',
        x: 0.75,
        y: 0.7,
        set: {
          tone: { freq: 55 },
          filter: { cutoff: 3200 },
          gran: { size: 420, density: 9, spread: 2, jitter: 7 },
          delay: { time: 0.75, feedback: 0.7 },
        },
      },
    ],
  },

  {
    id: 'grain-cloud',
    title: 'Grain cloud',
    notes:
      'One plain triangle wave turned into a texture by the granulator alone. "dust" is sparse clicks, "cloud" is dense overlapping grains spread across the stereo field, "shimmer" pitches every grain up an octave into a long delay. Try the space between all three.',
    nodes: {
      tone: { type: 'tone', x: C[0], y: R[0], params: { wave: WAVE.triangle, freq: 220, gain: 0.3 } },
      gran: { type: 'granulator', x: C[1], y: R[0], params: { size: 60, density: 40, position: 0.05, spread: 0.5, jitter: 0.3, width: 1 } },
      delay: { type: 'delay', x: C[2], y: R[0], params: { time: 0.37, feedback: 0.45, tone: 5000, mix: 0.35 } },
      out: { type: 'output', x: C[3], y: R[0] },
    },
    cables: [['tone', 'gran'], ['gran', 'delay'], ['delay', 'out']],
    presets: [
      { label: 'dust', x: 0.2, y: 0.25, set: { tone: { freq: 440, gain: 0.6 }, gran: { size: 12, density: 10, spread: 1, jitter: 0.5 } } },
      { label: 'cloud', x: 0.8, y: 0.25, set: { gran: { size: 180, density: 90, jitter: 0.2 } } },
      {
        label: 'shimmer',
        x: 0.5,
        y: 0.82,
        set: { gran: { size: 320, density: 25, pitch: 12, jitter: 0.1, spread: 1.5 }, delay: { time: 0.6, feedback: 0.72, tone: 7000, mix: 0.55 } },
      },
    ],
  },

  {
    id: 'dub-sweep',
    title: 'Dub sweep',
    notes:
      'A square-wave bass through a resonant lowpass into a dark, long feedback delay. Moving between "closed" and "open" sweeps the filter and also changes the delay time, so the echoes already in the loop slide in pitch like tape being sped up and slowed down.',
    nodes: {
      tone: { type: 'tone', x: C[0], y: R[0], params: { wave: WAVE.square, freq: 55, gain: 0.22 } },
      filter: { type: 'filter', x: C[1], y: R[0], params: { mode: MODE.lowpass, cutoff: 300, q: 10 } },
      delay: { type: 'delay', x: C[2], y: R[0], params: { time: 0.5, feedback: 0.8, tone: 1500, mix: 0.5 } },
      out: { type: 'output', x: C[3], y: R[0], params: { volume: 0.6 } },
    },
    cables: [['tone', 'filter'], ['filter', 'delay'], ['delay', 'out']],
    presets: [
      { label: 'closed', x: 0.15, y: 0.5, set: { filter: { cutoff: 140, q: 14 }, delay: { time: 0.5 } } },
      { label: 'open', x: 0.85, y: 0.5, set: { filter: { cutoff: 4200, q: 6 }, delay: { time: 0.25, tone: 3500 } } },
    ],
    cursor: { x: 0.3, y: 0.5 },
  },

  {
    id: 'ring-bells',
    title: 'Ring-mod bells',
    notes:
      'A ring modulator multiplies two waves, leaving only their sum and difference frequencies. At a 2:1 ratio ("harmonic") that is still musical; at an odd ratio ("inharmonic") it turns metallic and bell-like. Slowed right down to a few Hz ("tremolo") the same module becomes a volume wobble.',
    nodes: {
      tone: { type: 'tone', x: C[0], y: R[0], params: { wave: WAVE.sine, freq: 330, gain: 0.35 } },
      ring: { type: 'ringmod', x: C[1], y: R[0], params: { freq: 517, mix: 1 } },
      delay: { type: 'delay', x: C[2], y: R[0], params: { time: 0.45, feedback: 0.6, tone: 4000, mix: 0.45 } },
      out: { type: 'output', x: C[3], y: R[0] },
    },
    cables: [['tone', 'ring'], ['ring', 'delay'], ['delay', 'out']],
    presets: [
      { label: 'harmonic', x: 0.2, y: 0.2, set: { ring: { freq: 660 } } },
      { label: 'inharmonic', x: 0.8, y: 0.3, set: { ring: { freq: 517 }, tone: { freq: 293 } } },
      { label: 'tremolo', x: 0.45, y: 0.85, set: { ring: { freq: 5, mix: 0.7 }, delay: { feedback: 0.3 } } },
    ],
  },

  {
    id: 'feedback-howl',
    title: 'Feedback howl',
    notes:
      'A loop with no delay module in it: the mixer feeds a bandpass filter, which feeds back into the mixer. The engine passes the signal round the loop once per 128 samples, so with enough feedback ("singing", "screech") the loop sustains itself and howls. Once it howls the loop runs flat out, which is why the output volume is set so low. This only works in the Rust engine; the Web Audio engine silences loops like this.',
    nodes: {
      // A saw, not a sine: its harmonics give the loop energy near its resonance to grow from.
      tone: { type: 'tone', x: C[0], y: R[0], params: { wave: WAVE.saw, freq: 110, gain: 1 } },
      mixer: { type: 'mixer', x: C[1], y: R[0], params: { g1: 1, g2: 0.6, g3: 0, g4: 0, master: 1 } },
      filter: { type: 'filter', x: C[2], y: R[0], params: { mode: MODE.bandpass, cutoff: 600, q: 8 } },
      // Very low on purpose: once it howls, the loop runs at the engine's ceiling.
      out: { type: 'output', x: C[3], y: R[0], params: { volume: 0.03 } },
    },
    cables: [['tone', 'mixer', 0], ['mixer', 'filter'], ['filter', 'mixer', 1], ['mixer', 'out']],
    presets: [
      { label: 'tame', x: 0.2, y: 0.75, set: {} },
      // A wide band (low Q) so a loop resonance always falls inside it, whatever the sample rate.
      { label: 'singing', x: 0.55, y: 0.3, set: { mixer: { g2: 1.25 }, filter: { cutoff: 1500, q: 2.5 } } },
      { label: 'screech', x: 0.88, y: 0.8, set: { mixer: { g2: 1.4 }, filter: { cutoff: 3500, q: 4 } } },
    ],
  },

  {
    id: 'four-corners',
    title: 'Two voices, four corners',
    notes:
      'Two separate chains meet in the mixer: a granulated saw on input 1 and a ring-modulated sine on input 2. The four presets sit in the corners of the morph surface, so the cursor mixes both voices and their settings at once. The centre is an even blend of all four.',
    nodes: {
      saw: { type: 'tone', x: C[0], y: R[0], params: { wave: WAVE.saw, freq: 110, gain: 0.6 } },
      gran: { type: 'granulator', x: C[1], y: R[0], params: { size: 120, density: 25, spread: 1, jitter: 2 } },
      sine: { type: 'tone', x: C[0], y: R[1], params: { wave: WAVE.sine, freq: 165, gain: 0.35 } },
      ring: { type: 'ringmod', x: C[1], y: R[1], params: { freq: 440, mix: 0.8 } },
      mixer: { type: 'mixer', x: C[2], y: R[0], params: { g1: 0.8, g2: 0.8, g3: 0, g4: 0 } },
      delay: { type: 'delay', x: C[3], y: R[0], params: { time: 0.33, feedback: 0.5, mix: 0.4 } },
      out: { type: 'output', x: C[4], y: R[0] },
    },
    cables: [
      ['saw', 'gran'],
      ['gran', 'mixer', 0],
      ['sine', 'ring'],
      ['ring', 'mixer', 1],
      ['mixer', 'delay'],
      ['delay', 'out'],
    ],
    presets: [
      { label: 'grains only', x: 0.08, y: 0.08, set: { mixer: { g1: 1, g2: 0 } } },
      { label: 'bells only', x: 0.92, y: 0.08, set: { mixer: { g1: 0, g2: 1 }, ring: { freq: 587 } } },
      { label: 'bright', x: 0.08, y: 0.92, set: { saw: { freq: 220 }, gran: { size: 40, density: 60, pitch: 12 }, ring: { freq: 880 }, delay: { feedback: 0.3, mix: 0.25 } } },
      { label: 'deep', x: 0.92, y: 0.92, set: { saw: { freq: 55 }, sine: { freq: 82.5 }, gran: { size: 500, density: 8, jitter: 5 }, ring: { freq: 3 }, delay: { time: 0.9, feedback: 0.75, mix: 0.6 } } },
    ],
    cursor: { x: 0.5, y: 0.5 },
  },

  {
    id: 'movement',
    title: 'Movement (modulation)',
    notes:
      'The purple modules are modulation sources: their dotted cables move a parameter on their own. The LFO sweeps the filter, Random steps the grain pitch, and a slow smooth Random wobbles the delay time like worn tape. Each route has a depth slider under its parameter (drag left to invert, double-click for none). Morph from "drift" to "nervous": the presets change the modulators\' rates, not just the sound. Make your own route by dragging from a purple output onto any parameter. Rust engine only.',
    nodes: {
      tone: { type: 'tone', x: C[0], y: R[0], params: { wave: WAVE.saw, freq: 110, gain: 0.3 } },
      filter: { type: 'filter', x: C[1], y: R[0], params: { mode: MODE.lowpass, cutoff: 700, q: 6 } },
      gran: { type: 'granulator', x: C[2], y: R[0], params: { size: 120, density: 25, position: 0.15, spread: 0.3, jitter: 0 } },
      delay: { type: 'delay', x: C[3], y: R[0], params: { time: 0.42, feedback: 0.55, tone: 4500, mix: 0.35 } },
      out: { type: 'output', x: C[4], y: R[0] },
      lfo: { type: 'lfo', x: C[0], y: R[1] - 60, params: { shape: SHAPE.sine, rate: 0.12 } },
      steps: { type: 'random', x: C[0], y: R[1] + 80, params: { rate: 1.5, smooth: 0 } },
      wobble: { type: 'random', x: C[0], y: R[1] + 220, params: { rate: 0.7, smooth: 1 } },
    },
    cables: [['tone', 'filter'], ['filter', 'gran'], ['gran', 'delay'], ['delay', 'out']],
    mods: [
      ['lfo', 'filter', 'cutoff', 0.35],
      ['steps', 'gran', 'pitch', 0.125],
      ['wobble', 'delay', 'time', 0.04],
    ],
    presets: [
      { label: 'drift', x: 0.25, y: 0.3, set: { lfo: { rate: 0.08 }, steps: { rate: 0.6, smooth: 0.7 } } },
      {
        label: 'nervous',
        x: 0.75,
        y: 0.7,
        set: {
          lfo: { shape: SHAPE.square, rate: 5 },
          steps: { rate: 9, smooth: 0 },
          wobble: { rate: 4 },
          filter: { q: 10 },
          gran: { size: 45, density: 40 },
        },
      },
    ],
  },

  {
    id: 'new-sounds',
    title: 'Singing resonators',
    notes:
      'All four v0.4 modules. A buzzing saw pulses through the ring mod, the Wavefolder adds grit, the Resonator makes it ring in a chord, and Shimmer sends each echo back an octave higher. The Envelope Follower listens to the pulses and opens the resonator\'s brightness on every one (its dotted cable). Morph between "glass", "growl" and "bells"; try the resonator\'s chord menu. Rust engine only.',
    nodes: {
      tone: { type: 'tone', x: C[0], y: R[0], params: { wave: WAVE.saw, freq: 55, gain: 0.35 } },
      pulse: { type: 'ringmod', x: C[1], y: R[0], params: { freq: 2.5, mix: 1 } },
      fold: { type: 'fold', x: C[2], y: R[0], params: { drive: 3, fold: 0.4, tone: 9000, mix: 1 } },
      res: { type: 'resonator', x: C[3], y: R[0], params: { root: 220, chord: CHORD.minor, decay: 2.5, bright: 0.4, mix: 0.85 } },
      shim: { type: 'shimmer', x: C[4], y: R[0], params: { shift: 12, time: 0.45, feedback: 0.55, tone: 6000, mix: 0.35 } },
      out: { type: 'output', x: C[5], y: R[0], params: { volume: 0.5 } },
      follow: { type: 'follower', x: C[2], y: R[1], params: { attack: 5, release: 250, gain: 4 } },
      drift: { type: 'lfo', x: C[1], y: R[1] + 60, params: { shape: SHAPE.triangle, rate: 0.07 } },
    },
    cables: [['tone', 'pulse'], ['pulse', 'fold'], ['fold', 'res'], ['res', 'shim'], ['shim', 'out'], ['pulse', 'follow']],
    mods: [
      ['follow', 'res', 'bright', 0.5],
      ['drift', 'fold', 'drive', 0.25],
    ],
    presets: [
      { label: 'glass', x: 0.25, y: 0.25, set: { res: { root: 440, chord: CHORD.major, decay: 4 }, fold: { drive: 1.5, fold: 0.1 } } },
      {
        label: 'growl',
        x: 0.75,
        y: 0.35,
        set: {
          tone: { freq: 41 },
          pulse: { freq: 6 },
          fold: { drive: 10, fold: 1 },
          res: { root: 82, chord: CHORD.fifths, decay: 1.2, bright: 0.7 },
          shim: { shift: -12, feedback: 0.45 },
          out: { volume: 0.28 }, // folding hard is loud
        },
      },
      {
        label: 'bells',
        x: 0.45,
        y: 0.8,
        set: { pulse: { freq: 0.8 }, res: { root: 330, chord: CHORD.seventh, decay: 8, bright: 0.8 }, shim: { shift: 7, time: 0.7, feedback: 0.7, mix: 0.5 } },
      },
    ],
  },

  {
    id: 'spectral-freeze',
    title: 'Frozen chords',
    notes:
      'The Spectral Freeze module holds a moment of sound. A Random source steps a sawtooth between notes, the Granulator scatters each one into a cloud of pitches, and Spectral Freeze listens. Drag towards "frozen" and whatever is sounding holds still and sings on; "wash" holds it too but lets the phases drift into a shimmer. Back at "listening" it follows the live sound again. Rust engine only.',
    nodes: {
      tone: { type: 'tone', x: C[0], y: R[0], params: { wave: WAVE.saw, freq: 110, gain: 0.4 } },
      grains: { type: 'granulator', x: C[1], y: R[0], params: { size: 90, density: 25, position: 0.2, spread: 1, pitch: 0, jitter: 7, width: 1, freeze: 0, mix: 1 } },
      freeze: { type: 'spectral', x: C[2], y: R[0], params: { freeze: 0, blur: 0.3, drift: 0.1, mix: 1 } },
      out: { type: 'output', x: C[3], y: R[0], params: { volume: 0.5 } },
      steps: { type: 'random', x: C[0], y: R[1], params: { rate: 0.7, smooth: 0 } },
    },
    cables: [['tone', 'grains'], ['grains', 'freeze'], ['freeze', 'out']],
    mods: [['steps', 'tone', 'freq', 0.2]],
    presets: [
      { label: 'listening', x: 0.2, y: 0.3, set: {} },
      { label: 'frozen', x: 0.8, y: 0.3, set: { freeze: { freeze: 1, drift: 0 }, out: { volume: 0.7 } } },
      { label: 'wash', x: 0.5, y: 0.82, set: { freeze: { freeze: 1, drift: 1, blur: 0.8 }, out: { volume: 0.7 } } },
    ],
  },

  {
    id: 'drum-machine',
    title: 'Drum machine',
    notes:
      'One Clock drives four Step Sequencers in Euclidean mode, each striking a Drum. Morph between the presets to blend rhythms: hits, rotation, swing and the drum sounds all change together. Click a sequencer\'s mode to "steps" to draw your own pattern in its grid.',
    nodes: {
      clock: { type: 'clock', x: C[0], y: R[0], params: { bpm: 118, division: DIV.sixteenth } },
      kickSeq: { type: 'sequencer', x: C[1], y: R[0], params: { ...euclid(4), gate: 0.3 } },
      snareSeq: { type: 'sequencer', x: C[2], y: R[0], params: { ...euclid(2, 4), gate: 0.3 } },
      hatSeq: { type: 'sequencer', x: C[3], y: R[0], params: { ...euclid(4, 2), gate: 0.3 } },
      clapSeq: { type: 'sequencer', x: C[4], y: R[0], params: { ...euclid(0), gate: 0.3 } },
      kick: { type: 'drum', x: C[1], y: R[1], params: { voice: VOICE.kick, decay: 0.45, tone: 0.4, level: 1 } },
      snare: { type: 'drum', x: C[2], y: R[1], params: { voice: VOICE.snare, decay: 0.25, level: 0.6 } },
      hat: { type: 'drum', x: C[3], y: R[1], params: { voice: VOICE.hat, decay: 0.08, tone: 0.6, level: 0.45 } },
      clap: { type: 'drum', x: C[4], y: R[1], params: { voice: VOICE.clap, decay: 0.3, level: 0.55 } },
      mixer: { type: 'mixer', x: C[5], y: R[1] },
      delay: { type: 'delay', x: C[5] + 230, y: R[1], params: { time: 0.38, feedback: 0.3, mix: 0.12 } },
      out: { type: 'output', x: C[5] + 230, y: R[0], params: { volume: 0.6 } },
    },
    cables: [
      ['clock', 'kickSeq'], ['clock', 'snareSeq'], ['clock', 'hatSeq'], ['clock', 'clapSeq'],
      ['kickSeq', 'kick'], ['snareSeq', 'snare'], ['hatSeq', 'hat'], ['clapSeq', 'clap'],
      ['kick', 'mixer', 0], ['snare', 'mixer', 1], ['hat', 'mixer', 2], ['clap', 'mixer', 3],
      ['mixer', 'delay'], ['delay', 'out'],
    ],
    presets: [
      { label: 'four on the floor', x: 0.2, y: 0.25, set: {} },
      {
        label: 'broken',
        x: 0.8,
        y: 0.25,
        set: {
          clock: { swing: 0.18 },
          kickSeq: euclid(5),
          snareSeq: euclid(3, 4),
          hatSeq: { ...euclid(11), gate: 0.15 },
          clapSeq: euclid(2, 6),
        },
      },
      {
        label: 'half-time',
        x: 0.2,
        y: 0.78,
        set: {
          clock: { swing: 0.25 },
          kickSeq: euclid(3),
          snareSeq: euclid(1, 8),
          hatSeq: euclid(6, 1),
          hat: { decay: 0.2 },
          delay: { mix: 0.3, feedback: 0.5 },
        },
      },
      {
        label: 'metal',
        x: 0.8,
        y: 0.78,
        set: {
          snareSeq: euclid(0),
          hatSeq: euclid(16),
          hat: { decay: 0.03, level: 0.35 },
          clapSeq: euclid(7, 3),
          clap: { voice: VOICE.metal, tune: 1.6, decay: 0.5, level: 0.4 },
        },
      },
    ],
  },
  {
    id: 'step-melody',
    title: 'Step melody',
    notes:
      'A Step Sequencer plays a tune: its gate opens an Envelope on a Tone, and its value output moves the Tone\'s pitch, set here so the steps land on a two-octave pentatonic scale. The envelope also opens the filter on every note. Drag a step\'s bar to change its note; morph to "another tune" to blend into a second melody.',
    nodes: {
      clock: { type: 'clock', x: C[0], y: R[0], params: { bpm: 100, division: DIV.eighth } },
      seq: {
        type: 'sequencer',
        x: C[1],
        y: R[0],
        params: { length: 7, mode: 0, gate: 0.6, ...steps(semis([0, 7, 12, 10, 3, 15, 12, 5], 24), [1, 0, 1, 1, 0, 1, 1, 1]) },
      },
      tone: { type: 'tone', x: C[1], y: R[1], params: { wave: WAVE.saw, freq: 110, gain: 0.35 } },
      env: { type: 'envelope', x: C[2], y: R[0], params: { attack: 0.004, release: 0.28 } },
      filter: { type: 'filter', x: C[3], y: R[0], params: { cutoff: 700, q: 3 } },
      delay: { type: 'delay', x: C[4], y: R[0], params: { time: 0.45, feedback: 0.45, mix: 0.3 } },
      out: { type: 'output', x: C[5], y: R[0], params: { volume: 0.9 } },
    },
    cables: [
      ['clock', 'seq'], ['clock.bar', 'seq', 1],
      ['tone', 'env'], ['seq', 'env', 1],
      ['env', 'filter'], ['filter', 'delay'], ['delay', 'out'],
    ],
    mods: [
      ['seq.value', 'tone', 'freq', depthFor(24, 20, 5000)],
      ['env.env', 'filter', 'cutoff', 0.3],
    ],
    presets: [
      { label: 'pluck', x: 0.25, y: 0.3, set: {} },
      {
        label: 'bells',
        x: 0.75,
        y: 0.3,
        set: { tone: { wave: WAVE.sine, gain: 0.25 }, env: { release: 1.4 }, filter: { cutoff: 3000 }, delay: { feedback: 0.6, mix: 0.45 }, seq: { gate: 0.3 } },
      },
      {
        label: 'another tune',
        x: 0.5,
        y: 0.8,
        set: {
          clock: { division: DIV.sixteenth },
          seq: { length: 11, ...steps(semis([12, 10, 7, 5, 7, 3, 0, 3, 5, 7, 10, 15], 24), [1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 1]) },
          env: { release: 0.18 },
        },
      },
    ],
  },
  {
    id: 'ringing-rhythms',
    title: 'Ringing rhythms',
    notes:
      'Drums as material. A clap in a five-against-sixteen rhythm rings a Resonator, whose root note follows the same sequencer\'s step values, then climbs through a Shimmer. A kick in three-against-eight keeps time underneath. Morph to "smear" for long washes, to "tight" for a busier, drier pulse.',
    nodes: {
      clock: { type: 'clock', x: C[0], y: R[0], params: { bpm: 104, division: DIV.sixteenth } },
      seq: { type: 'sequencer', x: C[1], y: R[0], params: { ...euclid(5), gate: 0.2, ...steps(semis([0, 3, 7, 5, 0, 10, 7, 3, 12, 7, 5, 3, 0, 5, 7, 10], 12), []) } },
      kickSeq: { type: 'sequencer', x: C[0], y: R[1], params: { length: 7, mode: 1, hits: 3, gate: 0.3 } },
      clap: { type: 'drum', x: C[2], y: R[0], params: { voice: VOICE.clap, decay: 0.12, tone: 0.7, level: 0.8 } },
      kick: { type: 'drum', x: C[1], y: R[1], params: { voice: VOICE.kick, decay: 0.5, level: 0.9 } },
      res: { type: 'resonator', x: C[3], y: R[0], params: { root: 98, chord: CHORD.minor, decay: 1.8, bright: 0.6, mix: 0.9 } },
      shimmer: { type: 'shimmer', x: C[4], y: R[0], params: { shift: 12, time: 0.29, feedback: 0.5, mix: 0.35 } },
      mixer: { type: 'mixer', x: C[4], y: R[1], params: { g1: 0.8, g2: 0.7 } },
      out: { type: 'output', x: C[5], y: R[1], params: { volume: 0.55 } },
    },
    cables: [
      ['clock', 'seq'], ['clock', 'kickSeq'],
      ['seq', 'clap'], ['kickSeq', 'kick'],
      ['clap', 'res'], ['res', 'shimmer'], ['shimmer', 'mixer', 0], ['kick', 'mixer', 1], ['mixer', 'out'],
    ],
    mods: [['seq.value', 'res', 'root', depthFor(12, 40, 2000)]],
    presets: [
      { label: 'pulse', x: 0.3, y: 0.3, set: {} },
      { label: 'smear', x: 0.75, y: 0.35, set: { clock: { bpm: 84 }, res: { decay: 5, mix: 1 }, shimmer: { feedback: 0.78, mix: 0.55 }, mixer: { g2: 0.5 } } },
      { label: 'tight', x: 0.5, y: 0.8, set: { seq: { hits: 9, gate: 0.1 }, res: { decay: 0.45, mix: 0.7 }, shimmer: { mix: 0.1 }, clock: { swing: 0.12 } } },
    ],
  },
  {
    id: 'live-granular',
    title: 'Live granular (microphone)',
    notes:
      'Granulates whatever your microphone hears. Use headphones, or the speakers will feed back into the mic. "follow" stays close to what you play, "smear" reaches seconds back and stretches it, "frozen" stops recording and keeps granulating the last few seconds. Freeze switches on halfway between presets.',
    nodes: {
      mic: { type: 'input', x: C[0], y: R[0], params: { gain: 1.5 } },
      gran: { type: 'granulator', x: C[1], y: R[0], params: { size: 80, density: 30, position: 0.05, spread: 0.1, width: 0.9 } },
      delay: { type: 'delay', x: C[2], y: R[0], params: { time: 0.42, feedback: 0.5, mix: 0.35 } },
      out: { type: 'output', x: C[3], y: R[0], params: { volume: 0.6 } },
    },
    cables: [['mic', 'gran'], ['gran', 'delay'], ['delay', 'out']],
    presets: [
      { label: 'follow', x: 0.2, y: 0.3, set: {} },
      { label: 'smear', x: 0.75, y: 0.25, set: { gran: { position: 1, spread: 2, size: 400, density: 20, jitter: 2 } } },
      { label: 'frozen', x: 0.5, y: 0.85, set: { gran: { freeze: 1, position: 0.5, spread: 3, size: 250, density: 35, pitch: -12, jitter: 0.5 }, delay: { feedback: 0.65 } } },
    ],
  },
]

/** Replace the patch with an example. */
export function loadExample(patch: Patch, ex: Example) {
  patch.clear()
  const ids: Record<string, string> = {}
  for (const [key, n] of Object.entries(ex.nodes)) {
    warnUnknown(ex, key, n.type, n.params)
    ids[key] = patch.addNode(n.type, n.x, n.y, { params: n.params }).id
  }
  // `key` or `key.output`: the module's id and the output's index.
  const source = (ref: string): [string, number] => {
    const [key, port] = ref.split('.')
    const out = port === undefined ? 0 : spec(ex.nodes[key]?.type ?? '').outputs.indexOf(port)
    if (out < 0) console.warn(`[${ex.id}] ${key} has no output "${port}"`)
    return [ids[key], Math.max(0, out)]
  }
  for (const [from, to, inp = 0] of ex.cables) {
    if (!patch.connect(...source(from), ids[to], inp)) console.warn(`[${ex.id}] could not connect ${from} → ${to}:${inp}`)
  }
  for (const [from, to, param, depth] of ex.mods ?? []) {
    if (!patch.addMod(...source(from), ids[to], param, depth)) console.warn(`[${ex.id}] could not modulate ${to}.${param} from ${from}`)
  }
  const keyOf = Object.fromEntries(Object.entries(ids).map(([k, id]) => [id, k]))
  for (const p of ex.presets) {
    const values: Preset['values'] = {}
    for (const n of patch.doc.nodes) {
      const over = p.set[keyOf[n.id]]
      warnUnknown(ex, keyOf[n.id], n.type, over)
      values[n.id] = { ...n.params, ...over }
    }
    for (const key of Object.keys(p.set)) if (!ids[key]) console.warn(`[${ex.id}] preset "${p.label}" names unknown module "${key}"`)
    patch.addPreset(p.x, p.y, values, p.label)
  }
  patch.setMeta({ title: ex.title, notes: ex.notes })
  const c = ex.cursor ?? ex.presets[0]
  patch.setCursor(c.x, c.y)
}

function warnUnknown(ex: Example, key: string, type: string, params?: Params) {
  const names = new Set(spec(type).params.map((p) => p.name))
  for (const name of Object.keys(params ?? {})) if (!names.has(name)) console.warn(`[${ex.id}] ${key} (${type}) has no param "${name}"`)
}
