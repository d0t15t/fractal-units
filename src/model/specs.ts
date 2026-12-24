// What each module type looks like from the outside: ports and parameters.
// Pure data — the audio implementation lives in src/engine/factories.ts, keyed
// by the same `type`. Keeping these apart lets the engine be swapped (e.g. for
// a Rust/WASM one) without touching the model or UI.

import type { ParamSpec } from './params'

export interface ModuleSpec {
  type: string
  label: string
  category: 'source' | 'process' | 'utility' | 'modulation' | 'rhythm'
  /** A custom editor for some of the params (they get no slider): 'steps' draws the sequencer's grid. */
  ui?: 'steps'
  inputs: string[]
  outputs: string[]
  params: ParamSpec[]
}

const onOff = ['off', 'on']
const count = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => String(from + i))
/** The sequencer's step numbers, 1..16. */
export const STEP_INDEX = Array.from({ length: 16 }, (_, i) => i + 1)

export const SPECS: ModuleSpec[] = [
  {
    type: 'tone', label: 'Tone', category: 'source', inputs: [], outputs: ['out'],
    params: [
      { name: 'wave', label: 'wave', min: 0, max: 3, default: 2, options: ['sine', 'triangle', 'sawtooth', 'square'] },
      { name: 'freq', label: 'freq', min: 20, max: 5000, default: 110, curve: 'exp', unit: 'Hz' },
      { name: 'gain', label: 'gain', min: 0, max: 1, default: 0.2 },
    ],
  },
  {
    type: 'input', label: 'Live Input', category: 'source', inputs: [], outputs: ['out'],
    params: [{ name: 'gain', label: 'gain', min: 0, max: 4, default: 1 }],
  },
  {
    type: 'player', label: 'Looper', category: 'source', inputs: [], outputs: ['out'],
    params: [
      { name: 'rate', label: 'rate', min: 0.25, max: 4, default: 1, curve: 'exp', unit: '×' },
      { name: 'gain', label: 'gain', min: 0, max: 1.5, default: 0.8 },
    ],
  },
  {
    type: 'granulator', label: 'Granulator', category: 'process', inputs: ['in'], outputs: ['out'],
    params: [
      { name: 'size', label: 'grain size', min: 5, max: 1000, default: 80, curve: 'exp', unit: 'ms' },
      { name: 'density', label: 'density', min: 0.5, max: 200, default: 20, curve: 'exp', unit: '/s' },
      { name: 'position', label: 'position', min: 0.01, max: 4, default: 0.1, curve: 'exp', unit: 's' },
      { name: 'spread', label: 'spread', min: 0, max: 4, default: 0.3, unit: 's' },
      { name: 'pitch', label: 'pitch', min: -24, max: 24, default: 0, unit: 'st' },
      { name: 'jitter', label: 'pitch jitter', min: 0, max: 12, default: 0, unit: 'st' },
      { name: 'width', label: 'stereo width', min: 0, max: 1, default: 0.8 },
      { name: 'freeze', label: 'freeze', min: 0, max: 1, default: 0, options: onOff },
      { name: 'mix', label: 'mix', min: 0, max: 1, default: 1 },
    ],
  },
  {
    type: 'delay', label: 'Feedback Delay', category: 'process', inputs: ['in'], outputs: ['out'],
    params: [
      { name: 'time', label: 'time', min: 0.01, max: 2, default: 0.3, curve: 'exp', unit: 's' },
      { name: 'feedback', label: 'feedback', min: 0, max: 0.97, default: 0.5 },
      { name: 'tone', label: 'tone', min: 200, max: 16000, default: 6000, curve: 'exp', unit: 'Hz' },
      { name: 'mix', label: 'mix', min: 0, max: 1, default: 0.4 },
    ],
  },
  {
    type: 'filter', label: 'Filter', category: 'process', inputs: ['in'], outputs: ['out'],
    params: [
      { name: 'mode', label: 'mode', min: 0, max: 3, default: 0, options: ['lowpass', 'highpass', 'bandpass', 'notch'] },
      { name: 'cutoff', label: 'cutoff', min: 20, max: 18000, default: 1200, curve: 'exp', unit: 'Hz' },
      { name: 'q', label: 'resonance', min: 0.1, max: 30, default: 1, curve: 'exp' },
    ],
  },
  {
    type: 'ringmod', label: 'Ring Mod', category: 'process', inputs: ['in'], outputs: ['out'],
    params: [
      { name: 'freq', label: 'freq', min: 1, max: 4000, default: 220, curve: 'exp', unit: 'Hz' },
      { name: 'mix', label: 'mix', min: 0, max: 1, default: 1 },
    ],
  },
  {
    type: 'mixer', label: 'Mixer', category: 'utility', inputs: ['1', '2', '3', '4'], outputs: ['out'],
    params: [
      { name: 'g1', label: 'in 1', min: 0, max: 1.5, default: 0.8 },
      { name: 'g2', label: 'in 2', min: 0, max: 1.5, default: 0.8 },
      { name: 'g3', label: 'in 3', min: 0, max: 1.5, default: 0.8 },
      { name: 'g4', label: 'in 4', min: 0, max: 1.5, default: 0.8 },
      { name: 'master', label: 'master', min: 0, max: 1.5, default: 1 },
    ],
  },
  {
    type: 'output', label: 'Output', category: 'utility', inputs: ['in'], outputs: [],
    params: [{ name: 'volume', label: 'volume', min: 0, max: 1, default: 0.7 }],
  },
  {
    type: 'resonator', label: 'Resonator', category: 'process', inputs: ['in'], outputs: ['out'],
    params: [
      { name: 'root', label: 'root', min: 40, max: 2000, default: 110, curve: 'exp', unit: 'Hz' },
      { name: 'chord', label: 'chord', min: 0, max: 6, default: 2, options: ['octaves', 'fifths', 'major', 'minor', 'sus4', '7th', 'cluster'] },
      { name: 'decay', label: 'decay', min: 0.05, max: 10, default: 1.5, curve: 'exp', unit: 's' },
      { name: 'bright', label: 'brightness', min: 0, max: 1, default: 0.5 },
      { name: 'mix', label: 'mix', min: 0, max: 1, default: 0.8 },
    ],
  },
  {
    type: 'shimmer', label: 'Shimmer', category: 'process', inputs: ['in'], outputs: ['out'],
    params: [
      { name: 'shift', label: 'shift', min: -12, max: 12, default: 12, unit: 'st' },
      { name: 'time', label: 'time', min: 0.05, max: 2, default: 0.35, curve: 'exp', unit: 's' },
      { name: 'feedback', label: 'feedback', min: 0, max: 0.95, default: 0.6 },
      { name: 'tone', label: 'tone', min: 1000, max: 16000, default: 6000, curve: 'exp', unit: 'Hz' },
      { name: 'mix', label: 'mix', min: 0, max: 1, default: 0.4 },
    ],
  },
  {
    type: 'spectral', label: 'Spectral Freeze', category: 'process', inputs: ['in'], outputs: ['out'],
    params: [
      { name: 'freeze', label: 'freeze', min: 0, max: 1, default: 0, options: onOff },
      { name: 'blur', label: 'blur', min: 0, max: 1, default: 0.3 },
      { name: 'drift', label: 'drift', min: 0, max: 1, default: 0.3 },
      { name: 'mix', label: 'mix', min: 0, max: 1, default: 1 },
    ],
  },
  {
    type: 'fold', label: 'Wavefolder', category: 'process', inputs: ['in'], outputs: ['out'],
    params: [
      { name: 'drive', label: 'drive', min: 1, max: 20, default: 2, curve: 'exp', unit: '×' },
      { name: 'fold', label: 'saturate ↔ fold', min: 0, max: 1, default: 0.5 },
      { name: 'tone', label: 'tone', min: 500, max: 18000, default: 12000, curve: 'exp', unit: 'Hz' },
      { name: 'mix', label: 'mix', min: 0, max: 1, default: 1 },
    ],
  },
  // Modulation sources: drag from their output onto a parameter to modulate it.
  {
    type: 'lfo', label: 'LFO', category: 'modulation', inputs: [], outputs: ['mod'],
    params: [
      { name: 'shape', label: 'shape', min: 0, max: 4, default: 0, options: ['sine', 'triangle', 'ramp up', 'ramp down', 'square'] },
      { name: 'rate', label: 'rate', min: 0.01, max: 20, default: 0.25, curve: 'exp', unit: 'Hz' },
    ],
  },
  {
    type: 'random', label: 'Random', category: 'modulation', inputs: [], outputs: ['mod'],
    params: [
      { name: 'rate', label: 'rate', min: 0.05, max: 30, default: 1, curve: 'exp', unit: 'Hz' },
      { name: 'smooth', label: 'smooth', min: 0, max: 1, default: 0.5 },
    ],
  },
  {
    type: 'follower', label: 'Envelope Follower', category: 'modulation', inputs: ['in'], outputs: ['mod'],
    params: [
      { name: 'attack', label: 'attack', min: 1, max: 500, default: 10, curve: 'exp', unit: 'ms' },
      { name: 'release', label: 'release', min: 10, max: 3000, default: 200, curve: 'exp', unit: 'ms' },
      { name: 'gain', label: 'gain', min: 0.5, max: 20, default: 4, curve: 'exp', unit: '×' },
    ],
  },
  {
    type: 'clock', label: 'Clock', category: 'rhythm', inputs: [], outputs: ['clock', 'bar'],
    params: [
      { name: 'bpm', label: 'tempo', min: 40, max: 240, default: 120, unit: 'BPM' },
      { name: 'division', label: 'division', min: 0, max: 3, default: 2, options: ['1/4', '1/8', '1/16', '1/32'] },
      { name: 'swing', label: 'swing', min: 0, max: 0.5, default: 0 },
    ],
  },
  {
    type: 'sequencer', label: 'Step Sequencer', category: 'rhythm', inputs: ['clock', 'reset'], outputs: ['gate', 'value'], ui: 'steps',
    params: [
      { name: 'length', label: 'steps', min: 0, max: 15, default: 15, options: count(1, 16) },
      { name: 'mode', label: 'mode', min: 0, max: 1, default: 0, options: ['steps', 'euclid'] },
      { name: 'hits', label: 'hits', min: 0, max: 16, default: 4, options: count(0, 16) },
      { name: 'rotate', label: 'rotate', min: 0, max: 15, default: 0, options: count(0, 15) },
      { name: 'gate', label: 'gate length', min: 0.01, max: 1, default: 0.5 },
      ...STEP_INDEX.map((i) => ({ name: `v${i}`, label: `step ${i}`, min: 0, max: 1, default: 0.5, hidden: true })),
      ...STEP_INDEX.map((i) => ({ name: `g${i}`, label: `step ${i} on`, min: 0, max: 1, default: i % 4 === 1 ? 1 : 0, options: onOff, hidden: true })),
    ],
  },
  {
    type: 'envelope', label: 'Envelope', category: 'rhythm', inputs: ['in', 'gate'], outputs: ['out', 'env'],
    params: [
      { name: 'attack', label: 'attack', min: 0.001, max: 2, default: 0.005, curve: 'exp', unit: 's' },
      { name: 'release', label: 'release', min: 0.01, max: 8, default: 0.3, curve: 'exp', unit: 's' },
      { name: 'hold', label: 'shape', min: 0, max: 1, default: 0, options: ['one-shot', 'held'] },
    ],
  },
  {
    type: 'drum', label: 'Drum', category: 'rhythm', inputs: ['strike'], outputs: ['out'],
    params: [
      { name: 'voice', label: 'voice', min: 0, max: 4, default: 0, options: ['kick', 'snare', 'hi-hat', 'clap', 'metal'] },
      { name: 'tune', label: 'tune', min: 0.25, max: 4, default: 1, curve: 'exp', unit: '×' },
      { name: 'decay', label: 'decay', min: 0.02, max: 3, default: 0.4, curve: 'exp', unit: 's' },
      { name: 'tone', label: 'tone', min: 0, max: 1, default: 0.5 },
      { name: 'level', label: 'level', min: 0, max: 1.5, default: 0.8 },
    ],
  },
]

const BY_TYPE = new Map(SPECS.map((s) => [s.type, s]))

export function spec(type: string): ModuleSpec {
  const s = BY_TYPE.get(type)
  if (!s) throw new Error(`Unknown module type: ${type}`)
  return s
}
