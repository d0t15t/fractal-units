// The patch document: the single source of truth. The UI changes it only
// through these methods; the engine and the UI both listen to its events.
// Everything here is plain, JSON-serialisable data.

import { spec } from './specs'
import { clampParam, fromNorm, toNorm } from './params'

/** An audio file a Looper plays: `id` is a hash of the file, which lives in the browser's sample store. */
export interface SampleRef { id: string; name: string }
export interface PatchNode {
  id: string
  type: string
  x: number
  y: number
  params: Record<string, number>
  /** Looper audio. Optional so older patches load. */
  sample?: SampleRef
}
export interface Connection { id: string; from: string; out: number; to: string; in: number }
/**
 * A modulation route: a module's output moves one parameter of another module
 * around its set value. Depth is the swing in slider units (-1..1) per unit of
 * source signal, so 0.5 sweeps half the slider each way.
 */
export interface ModRoute { id: string; from: string; out: number; to: string; param: string; depth: number }
/** A snapshot of parameter values placed at a point (0..1, 0..1) on the morph surface. */
export interface Preset { id: string; x: number; y: number; values: Record<string, Record<string, number>>; label?: string }
/**
 * A recorded morph-cursor gesture, played back as a loop.
 * `points` is flat: t (seconds from the start), x, y, t, x, y, …
 */
export interface Motion { points: number[]; duration: number; speed: number }
/**
 * How the morph cursor moves after you let go of it.
 * - off: it stays where you left it
 * - drift: it keeps the speed of your flick, slows with friction, bounces off the edges
 * - orbit: as drift, and every preset pulls on it like gravity
 */
export interface Physics { mode: 'off' | 'drift' | 'orbit'; friction: number }
/** What a MIDI control drives: a module parameter, or one axis of the morph cursor. */
export type MidiTarget = { node: string; param: string } | { cursor: 'x' | 'y' }
/** A MIDI CC mapped to a target. `channel` is 0–15, or -1 for any channel. */
export interface MidiMap { cc: number; channel: number; target: MidiTarget }
/** A title and a few lines about what the patch does and what to try. */
export interface PatchMeta { title: string; notes: string }
export interface PatchDoc {
  version: 1
  nodes: PatchNode[]
  connections: Connection[]
  /** Optional so patches saved before modulation still load. */
  mods?: ModRoute[]
  presets: Preset[]
  cursor: { x: number; y: number }
  motion?: Motion
  physics?: Physics
  midi?: MidiMap[]
  meta?: PatchMeta
}

export type PatchEvent =
  | { kind: 'nodeAdded'; node: PatchNode }
  | { kind: 'nodeRemoved'; id: string }
  | { kind: 'nodeMoved'; id: string }
  | { kind: 'sample'; id: string }
  | { kind: 'connected'; conn: Connection }
  | { kind: 'disconnected'; conn: Connection }
  /** `auto`: moved by the morph surface (the cursor or a preset), not edited directly. */
  | { kind: 'param'; id: string; name: string; value: number; auto?: boolean }
  | { kind: 'modAdded'; mod: ModRoute }
  | { kind: 'modRemoved'; mod: ModRoute }
  | { kind: 'modDepth'; mod: ModRoute }
  | { kind: 'presets' }
  | { kind: 'meta' }
  | { kind: 'motion' }
  | { kind: 'physics' }
  | { kind: 'midi' }

type Listener = (e: PatchEvent) => void

export function sameTarget(a: MidiTarget, b: MidiTarget): boolean {
  if ('cursor' in a || 'cursor' in b) return 'cursor' in a && 'cursor' in b && a.cursor === b.cursor
  return a.node === b.node && a.param === b.param
}

const clampDepth = (d: number) => Math.min(1, Math.max(-1, Number.isFinite(d) ? d : 0))
const uid = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 8)}`

export const emptyDoc = (): PatchDoc => ({ version: 1, nodes: [], connections: [], mods: [], presets: [], cursor: { x: 0.5, y: 0.5 } })

export class Patch {
  doc: PatchDoc = emptyDoc()
  private listeners = new Set<Listener>()
  /** True while the morph surface is setting parameters. */
  private morphing = false

  on(fn: Listener): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private emit(e: PatchEvent) {
    for (const fn of this.listeners) fn(e)
  }

  getNode(id: string): PatchNode | undefined {
    return this.doc.nodes.find((n) => n.id === id)
  }

  // ── nodes & connections ────────────────────────────────────────────────

  /** `index`: where in the module list it goes (undo puts modules back where they were). */
  addNode(type: string, x: number, y: number, opts: { id?: string; params?: Record<string, number>; index?: number; sample?: SampleRef } = {}): PatchNode {
    const s = spec(type)
    const params: Record<string, number> = {}
    for (const p of s.params) params[p.name] = clampParam(p, opts.params?.[p.name] ?? p.default)
    const node: PatchNode = { id: opts.id ?? uid(type), type, x, y, params }
    if (opts.sample) node.sample = { ...opts.sample }
    this.doc.nodes.splice(opts.index ?? this.doc.nodes.length, 0, node)
    this.emit({ kind: 'nodeAdded', node })
    return node
  }

  removeNode(id: string) {
    for (const c of this.doc.connections.filter((c) => c.from === id || c.to === id)) this.disconnect(c.id)
    for (const m of this.mods.filter((m) => m.from === id || m.to === id)) this.removeMod(m.id)
    if (this.doc.midi?.some((m) => 'node' in m.target && m.target.node === id)) {
      this.doc.midi = this.doc.midi.filter((m) => !('node' in m.target && m.target.node === id))
      this.emit({ kind: 'midi' })
    }
    this.doc.nodes = this.doc.nodes.filter((n) => n.id !== id)
    for (const p of this.doc.presets) delete p.values[id]
    this.emit({ kind: 'nodeRemoved', id })
  }

  moveNode(id: string, x: number, y: number) {
    const n = this.getNode(id)
    if (!n) return
    n.x = x
    n.y = y
    this.emit({ kind: 'nodeMoved', id })
  }

  /**
   * Set or clear the audio a Looper plays. Setting the same file again still
   * notifies, so engines reload it (e.g. after it was missing from this browser).
   */
  setSample(id: string, sample: SampleRef | undefined) {
    const n = this.getNode(id)
    if (!n) return
    if (sample) n.sample = { id: sample.id, name: sample.name }
    else delete n.sample
    this.emit({ kind: 'sample', id })
  }

  connect(from: string, out: number, to: string, inp: number, id?: string): Connection | null {
    const a = this.getNode(from)
    const b = this.getNode(to)
    if (!a || !b) return null
    if (out >= spec(a.type).outputs.length || inp >= spec(b.type).inputs.length) return null
    if (this.doc.connections.some((c) => c.from === from && c.out === out && c.to === to && c.in === inp)) return null
    const conn: Connection = { id: id ?? uid('c'), from, out, to, in: inp }
    this.doc.connections.push(conn)
    this.emit({ kind: 'connected', conn })
    return conn
  }

  disconnect(id: string) {
    const conn = this.doc.connections.find((c) => c.id === id)
    if (!conn) return
    this.doc.connections = this.doc.connections.filter((c) => c.id !== id)
    this.emit({ kind: 'disconnected', conn })
  }

  // ── modulation ─────────────────────────────────────────────────────────

  get mods(): ModRoute[] {
    return (this.doc.mods ??= [])
  }

  addMod(from: string, out: number, to: string, param: string, depth = 0.3, id?: string): ModRoute | null {
    const a = this.getNode(from)
    const b = this.getNode(to)
    if (!a || !b || from === to) return null
    if (out >= spec(a.type).outputs.length || !spec(b.type).params.some((p) => p.name === param)) return null
    if (this.mods.some((m) => m.from === from && m.out === out && m.to === to && m.param === param)) return null
    const mod: ModRoute = { id: id ?? uid('m'), from, out, to, param, depth: clampDepth(depth) }
    this.mods.push(mod)
    this.emit({ kind: 'modAdded', mod })
    return mod
  }

  setModDepth(id: string, depth: number) {
    const mod = this.mods.find((m) => m.id === id)
    if (!mod || mod.depth === clampDepth(depth)) return
    mod.depth = clampDepth(depth)
    this.emit({ kind: 'modDepth', mod })
  }

  removeMod(id: string) {
    const mod = this.mods.find((m) => m.id === id)
    if (!mod) return
    this.doc.mods = this.mods.filter((m) => m.id !== id)
    this.emit({ kind: 'modRemoved', mod })
  }

  setParam(id: string, name: string, value: number) {
    const n = this.getNode(id)
    const p = n && spec(n.type).params.find((p) => p.name === name)
    if (!n || !p) return
    const v = clampParam(p, value)
    if (n.params[name] === v) return
    n.params[name] = v
    this.emit({ kind: 'param', id, name, value: v, ...(this.morphing ? { auto: true } : {}) })
  }

  // ── morph surface ──────────────────────────────────────────────────────

  /** The preset sitting under the cursor, if any. */
  presetAtCursor(radius = 0.02): Preset | undefined {
    const { x, y } = this.doc.cursor
    return this.doc.presets.find((p) => Math.hypot(p.x - x, p.y - y) <= radius)
  }

  /** Store the current parameter values at the cursor: overwrite the preset there, or create one. */
  capturePreset(): Preset {
    const existing = this.presetAtCursor()
    const values = this.snapshot()
    if (existing) {
      existing.values = values
      this.emit({ kind: 'presets' })
      return existing
    }
    const preset: Preset = { id: uid('p'), x: this.doc.cursor.x, y: this.doc.cursor.y, values }
    this.doc.presets.push(preset)
    this.emit({ kind: 'presets' })
    return preset
  }

  /** Place a preset with explicit values (used to build example patches). */
  addPreset(x: number, y: number, values: Preset['values'], label?: string): Preset {
    const preset: Preset = { id: uid('p'), x, y, values: structuredClone(values), ...(label ? { label } : {}) }
    this.doc.presets.push(preset)
    this.emit({ kind: 'presets' })
    return preset
  }

  // ── MIDI mappings ──────────────────────────────────────────────────────

  get midi(): MidiMap[] {
    return this.doc.midi ?? []
  }

  /** Map a CC to a target, replacing whatever that target was mapped to. */
  mapMidi(cc: number, channel: number, target: MidiTarget) {
    this.doc.midi = [...this.midi.filter((m) => !sameTarget(m.target, target)), { cc, channel, target: { ...target } }]
    this.emit({ kind: 'midi' })
  }

  unmapMidi(target: MidiTarget) {
    if (!this.midi.some((m) => sameTarget(m.target, target))) return
    this.doc.midi = this.midi.filter((m) => !sameTarget(m.target, target))
    this.emit({ kind: 'midi' })
  }

  /** `undefined` goes back to the default (undo uses this for patches that never set it). */
  setPhysics(physics: Physics | undefined) {
    this.doc.physics = physics && { mode: physics.mode, friction: Math.min(1, Math.max(0, physics.friction)) }
    this.emit({ kind: 'physics' })
  }

  setMotion(motion: Motion | undefined) {
    this.doc.motion = motion ? structuredClone(motion) : undefined
    this.emit({ kind: 'motion' })
  }

  setMeta(meta: PatchMeta | undefined) {
    this.doc.meta = meta ? { ...meta } : undefined
    this.emit({ kind: 'meta' })
  }

  /** Replace every preset (undo uses this), optionally move the cursor, and blend again. */
  setPresets(presets: Preset[], cursor?: { x: number; y: number }) {
    this.doc.presets = structuredClone(presets)
    if (cursor) this.doc.cursor = { ...cursor }
    this.morph()
    this.emit({ kind: 'presets' })
  }

  /** Replace every MIDI mapping (undo uses this). Mappings to missing modules are dropped. */
  setMidi(maps: MidiMap[]) {
    this.doc.midi = structuredClone(maps).filter((m) => !('node' in m.target) || this.getNode(m.target.node))
    this.emit({ kind: 'midi' })
  }

  movePreset(id: string, x: number, y: number) {
    const p = this.doc.presets.find((p) => p.id === id)
    if (!p) return
    p.x = x
    p.y = y
    this.morph()
    this.emit({ kind: 'presets' })
  }

  removePreset(id: string) {
    this.doc.presets = this.doc.presets.filter((p) => p.id !== id)
    this.morph()
    this.emit({ kind: 'presets' })
  }

  setCursor(x: number, y: number) {
    this.doc.cursor = { x, y }
    this.morph()
    this.emit({ kind: 'presets' })
  }

  /** Each preset's share of the current sound, for display. */
  presetWeights(): number[] {
    const w = this.rawWeights()
    const sum = w.reduce((a, b) => a + b, 0) || 1
    return w.map((v) => v / sum)
  }

  private rawWeights(): number[] {
    const { x, y } = this.doc.cursor
    // Inverse distance weighting, power 2. A preset right under the cursor wins outright.
    return this.doc.presets.map((p) => {
      const d2 = (p.x - x) ** 2 + (p.y - y) ** 2
      return d2 < 1e-8 ? 1e8 : 1 / d2
    })
  }

  private snapshot(): Preset['values'] {
    const values: Preset['values'] = {}
    for (const n of this.doc.nodes) values[n.id] = { ...n.params }
    return values
  }

  /** Blend every parameter between presets, in normalised (slider) space. */
  private morph() {
    const presets = this.doc.presets
    if (!presets.length) return
    const w = this.rawWeights()
    this.morphing = true
    try {
      this.morphAll(presets, w)
    } finally {
      this.morphing = false
    }
  }

  private morphAll(presets: Preset[], w: number[]) {
    for (const n of this.doc.nodes) {
      for (const p of spec(n.type).params) {
        let sum = 0
        let wsum = 0
        presets.forEach((pr, i) => {
          const v = pr.values[n.id]?.[p.name]
          if (v === undefined) return
          sum += w[i] * toNorm(p, v)
          wsum += w[i]
        })
        if (wsum > 0) this.setParam(n.id, p.name, fromNorm(p, sum / wsum))
      }
    }
  }

  // ── whole document ─────────────────────────────────────────────────────

  clear() {
    for (const n of [...this.doc.nodes]) this.removeNode(n.id)
    this.doc = emptyDoc()
    this.emit({ kind: 'presets' })
    this.emit({ kind: 'meta' })
    this.emit({ kind: 'motion' })
    this.emit({ kind: 'physics' })
    this.emit({ kind: 'midi' })
  }

  load(doc: PatchDoc) {
    this.clear()
    for (const n of doc.nodes ?? []) {
      try {
        this.addNode(n.type, n.x, n.y, { id: n.id, params: n.params, sample: n.sample })
      } catch (err) {
        console.warn('Skipping node', n, err)
      }
    }
    for (const c of doc.connections ?? []) this.connect(c.from, c.out, c.to, c.in, c.id)
    for (const m of doc.mods ?? []) this.addMod(m.from, m.out, m.to, m.param, m.depth, m.id)
    this.doc.presets = structuredClone(doc.presets ?? [])
    this.doc.cursor = { ...(doc.cursor ?? { x: 0.5, y: 0.5 }) }
    this.doc.meta = doc.meta ? { ...doc.meta } : undefined
    this.doc.motion = doc.motion?.points?.length ? structuredClone(doc.motion) : undefined
    this.doc.midi = (doc.midi ?? []).filter((m) => !('node' in m.target) || this.getNode(m.target.node))
    this.doc.physics = doc.physics ? { ...doc.physics } : undefined
    this.emit({ kind: 'presets' })
    this.emit({ kind: 'meta' })
    this.emit({ kind: 'motion' })
    this.emit({ kind: 'physics' })
    this.emit({ kind: 'midi' })
  }

  serialize(): PatchDoc {
    return structuredClone(this.doc)
  }
}
