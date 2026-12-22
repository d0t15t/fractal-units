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
/**
 * A snapshot of parameter values placed at a point (0..1, 0..1) on the morph surface.
 * `gravity` (0.25–4, default 1) scales how hard it pulls in the blend.
 */
export interface Preset { id: string; x: number; y: number; values: Record<string, Record<string, number>>; label?: string; gravity?: number }

export const GRAVITY_MIN = 0.25
export const GRAVITY_MAX = 4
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
/** What a MIDI control drives: a module parameter, or one axis of a morph cursor (`surface` unset: the main one). */
export type MidiTarget = { node: string; param: string } | { cursor: 'x' | 'y'; surface?: string }
/** A MIDI CC mapped to a target. `channel` is 0–15, or -1 for any channel. */
export interface MidiMap { cc: number; channel: number; target: MidiTarget }
/** A named snapshot of every parameter, recalled by switching or crossfading. */
export interface Scene { id: string; name: string; values: Record<string, Record<string, number>> }
/** A module parameter, by module id and parameter name. */
export interface ParamRef { node: string; param: string }
/**
 * An extra morph surface, with its own presets and cursor, that blends only
 * the parameters it owns. The main surface (the document's `presets` and
 * `cursor`) blends every parameter no extra surface owns, so the two never
 * pull the same parameter. A parameter belongs to at most one surface.
 */
export interface Surface { id: string; name: string; params: ParamRef[]; presets: Preset[]; cursor: { x: number; y: number } }
/** Presets and a cursor: the main surface (the document itself) or an extra `Surface`. */
export interface Pad { presets: Preset[]; cursor: { x: number; y: number } }
/** A title and a few lines about what the patch does and what to try. */
export interface PatchMeta { title: string; notes: string; /** Who made it (gallery patches). */ author?: string }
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
  scenes?: Scene[]
  /** Seconds a scene recall takes to crossfade (0 switches at once). */
  sceneFade?: number
  /** Extra morph surfaces, each owning some parameters. */
  surfaces?: Surface[]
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
  | { kind: 'scenes' }
  /** Extra surfaces added, removed, renamed, or given different parameters. */
  | { kind: 'surfaces' }

type Listener = (e: PatchEvent) => void

export function sameTarget(a: MidiTarget, b: MidiTarget): boolean {
  if ('cursor' in a || 'cursor' in b) return 'cursor' in a && 'cursor' in b && a.cursor === b.cursor && a.surface === b.surface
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
  /**
   * Fingers on the morph surface while more than one is down (multi-touch).
   * Not saved: the document keeps their centre as the cursor.
   */
  touches: { x: number; y: number }[] = []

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
    for (const sc of this.scenes) delete sc.values[id]
    if (this.surfaces.some((s) => s.params.some((r) => r.node === id) || s.presets.some((p) => p.values[id]))) {
      for (const s of this.surfaces) {
        s.params = s.params.filter((r) => r.node !== id)
        for (const p of s.presets) delete p.values[id]
      }
      this.emit({ kind: 'surfaces' })
    }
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

  // Methods with a `surface` argument act on that extra surface; left out, on the main one.

  get surfaces(): Surface[] {
    return this.doc.surfaces ?? []
  }

  /** An extra surface's presets and cursor, or the main surface's (the document). */
  pad(surface?: string): Pad {
    return (surface && this.surfaces.find((s) => s.id === surface)) || this.doc
  }

  /** The extra surface that owns a parameter, if any. */
  ownerOf(node: string, param: string): Surface | undefined {
    return this.surfaces.find((s) => s.params.some((r) => r.node === node && r.param === param))
  }

  /** The preset sitting under the cursor, if any. */
  presetAtCursor(radius = 0.02, surface?: string): Preset | undefined {
    const pad = this.pad(surface)
    const { x, y } = pad.cursor
    return pad.presets.find((p) => Math.hypot(p.x - x, p.y - y) <= radius)
  }

  /**
   * Store the current parameter values at the cursor: overwrite the preset
   * there, or create one. An extra surface stores only the parameters it owns.
   */
  capturePreset(surface?: string): Preset {
    const pad = this.pad(surface)
    const existing = this.presetAtCursor(0.02, surface)
    const values = this.snapshot(surface)
    if (existing) {
      existing.values = values
      this.emit({ kind: 'presets' })
      return existing
    }
    const preset: Preset = { id: uid('p'), x: pad.cursor.x, y: pad.cursor.y, values }
    pad.presets.push(preset)
    this.emit({ kind: 'presets' })
    return preset
  }

  /** Place a preset with explicit values (used to build example patches). */
  addPreset(x: number, y: number, values: Preset['values'], label?: string, surface?: string): Preset {
    const preset: Preset = { id: uid('p'), x, y, values: structuredClone(values), ...(label ? { label } : {}) }
    this.pad(surface).presets.push(preset)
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

  // ── scenes ─────────────────────────────────────────────────────────────

  get scenes(): Scene[] {
    return this.doc.scenes ?? []
  }

  /** Snapshot every parameter as a new scene. */
  addScene(name?: string): Scene {
    const scene: Scene = { id: uid('s'), name: name ?? `scene ${this.scenes.length + 1}`, values: this.snapshot() }
    this.doc.scenes = [...this.scenes, scene]
    this.emit({ kind: 'scenes' })
    return scene
  }

  /** Overwrite a scene with the current values. */
  updateScene(id: string) {
    const scene = this.scenes.find((s) => s.id === id)
    if (!scene) return
    scene.values = this.snapshot()
    this.emit({ kind: 'scenes' })
  }

  renameScene(id: string, name: string) {
    const scene = this.scenes.find((s) => s.id === id)
    if (!scene || !name.trim()) return
    scene.name = name.trim()
    this.emit({ kind: 'scenes' })
  }

  removeScene(id: string) {
    if (!this.scenes.some((s) => s.id === id)) return
    this.doc.scenes = this.scenes.filter((s) => s.id !== id)
    this.emit({ kind: 'scenes' })
  }

  /** Replace every scene and the fade time (undo uses this). */
  setScenes(scenes: Scene[] | undefined, fade?: number) {
    this.doc.scenes = scenes?.length ? structuredClone(scenes) : undefined
    this.doc.sceneFade = fade
    this.emit({ kind: 'scenes' })
  }

  setSceneFade(seconds: number) {
    this.doc.sceneFade = Math.min(30, Math.max(0, Number.isFinite(seconds) ? seconds : 0))
    this.emit({ kind: 'scenes' })
  }

  /**
   * Set parameters as playing rather than editing (a scene crossfade): like
   * the morph surface's changes, they are never undo steps.
   */
  perform(fn: () => void) {
    const was = this.morphing
    this.morphing = true
    try {
      fn()
    } finally {
      this.morphing = was
    }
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

  /** A preset on any surface, by id, with the surface it is on (undefined: the main one). */
  private findPreset(id: string): { preset: Preset; pad: Pad; surface?: string } | undefined {
    const main = this.doc.presets.find((p) => p.id === id)
    if (main) return { preset: main, pad: this.doc }
    for (const s of this.surfaces) {
      const preset = s.presets.find((p) => p.id === id)
      if (preset) return { preset, pad: s, surface: s.id }
    }
  }

  movePreset(id: string, x: number, y: number) {
    const f = this.findPreset(id)
    if (!f) return
    f.preset.x = x
    f.preset.y = y
    this.morph(f.surface)
    this.emit({ kind: 'presets' })
  }

  /** How hard a preset pulls in the blend: 1 is normal. */
  setPresetGravity(id: string, gravity: number) {
    const f = this.findPreset(id)
    if (!f || !Number.isFinite(gravity)) return
    const p = f.preset
    const g = Math.min(GRAVITY_MAX, Math.max(GRAVITY_MIN, gravity))
    if (Math.abs(g - 1) < 0.02) delete p.gravity // snap back to normal near 1
    else p.gravity = Math.round(g * 100) / 100
    this.morph(f.surface)
    this.emit({ kind: 'presets' })
  }

  removePreset(id: string) {
    const f = this.findPreset(id)
    if (!f) return
    f.pad.presets = f.pad.presets.filter((p) => p.id !== id)
    this.morph(f.surface)
    this.emit({ kind: 'presets' })
  }

  setCursor(x: number, y: number, surface?: string) {
    const pad = this.pad(surface)
    if (pad === this.doc) this.touches = []
    pad.cursor = { x, y }
    this.morph(surface)
    this.emit({ kind: 'presets' })
  }

  // ── extra surfaces ─────────────────────────────────────────────────────

  addSurface(name?: string): Surface {
    const s: Surface = { id: uid('sf'), name: name?.trim() || `surface ${this.surfaces.length + 2}`, params: [], presets: [], cursor: { x: 0.5, y: 0.5 } }
    this.doc.surfaces = [...this.surfaces, s]
    this.emit({ kind: 'surfaces' })
    return s
  }

  /** Remove an extra surface; its parameters go back to the main surface. */
  removeSurface(id: string) {
    if (!this.surfaces.some((s) => s.id === id)) return
    const rest = this.surfaces.filter((s) => s.id !== id)
    this.doc.surfaces = rest.length ? rest : undefined
    if (this.doc.midi?.some((m) => 'cursor' in m.target && m.target.surface === id)) {
      this.doc.midi = this.doc.midi.filter((m) => !('cursor' in m.target && m.target.surface === id))
      this.emit({ kind: 'midi' })
    }
    this.emit({ kind: 'surfaces' })
    this.emit({ kind: 'presets' })
  }

  renameSurface(id: string, name: string) {
    const s = this.surfaces.find((s) => s.id === id)
    if (!s || !name.trim() || s.name === name.trim()) return
    s.name = name.trim()
    this.emit({ kind: 'surfaces' })
  }

  /** Give a parameter to an extra surface (taking it from any other), or back to the main surface if it already has it. */
  toggleSurfaceParam(id: string, node: string, param: string) {
    const s = this.surfaces.find((s) => s.id === id)
    if (!s || !this.getNode(node)) return
    const had = s.params.some((r) => r.node === node && r.param === param)
    for (const o of this.surfaces) o.params = o.params.filter((r) => !(r.node === node && r.param === param))
    if (!had) s.params.push({ node, param })
    this.emit({ kind: 'surfaces' })
  }

  /** Replace every extra surface (undo uses this) and blend each again. */
  setSurfaces(surfaces: Surface[] | undefined) {
    const list = structuredClone(surfaces ?? []).map((s) => ({ ...s, params: s.params.filter((r) => this.getNode(r.node)) }))
    this.doc.surfaces = list.length ? list : undefined
    for (const s of list) this.morph(s.id)
    this.emit({ kind: 'surfaces' })
    this.emit({ kind: 'presets' })
  }

  /**
   * Several fingers at once: each makes its own blend and the sound is their
   * average. One point (or none) is the same as `setCursor`.
   */
  setTouches(points: { x: number; y: number }[]) {
    if (points.length < 2) {
      if (points.length) this.setCursor(points[0].x, points[0].y)
      return
    }
    this.touches = points.map(({ x, y }) => ({ x, y }))
    const n = points.length
    this.doc.cursor = { x: points.reduce((a, p) => a + p.x, 0) / n, y: points.reduce((a, p) => a + p.y, 0) / n }
    this.morph()
    this.emit({ kind: 'presets' })
  }

  /** Each preset's share of the current sound, for display. */
  presetWeights(surface?: string): number[] {
    const w = this.rawWeights(surface)
    const sum = w.reduce((a, b) => a + b, 0) || 1
    return w.map((v) => v / sum)
  }

  private rawWeights(surface?: string): number[] {
    const pad = this.pad(surface)
    // Several fingers only ever play the main surface.
    if (pad === this.doc && this.touches.length > 1) {
      // Each finger's blend, normalised, then averaged.
      const sum = pad.presets.map(() => 0)
      for (const t of this.touches) {
        const w = this.weightsAt(pad.presets, t.x, t.y)
        const total = w.reduce((a, b) => a + b, 0) || 1
        w.forEach((v, i) => (sum[i] += v / total))
      }
      return sum
    }
    return this.weightsAt(pad.presets, pad.cursor.x, pad.cursor.y)
  }

  private weightsAt(presets: Preset[], x: number, y: number): number[] {
    // Inverse distance weighting, power 2, scaled by gravity. A preset right under the point wins outright.
    return presets.map((p) => {
      const d2 = (p.x - x) ** 2 + (p.y - y) ** 2
      return (p.gravity ?? 1) * (d2 < 1e-8 ? 1e8 : 1 / d2)
    })
  }

  /** Whether a surface blends this parameter: an extra one only its own, the main one all the others. */
  private blends(surface: string | undefined, node: string, param: string): boolean {
    const owner = this.ownerOf(node, param)
    return surface ? owner?.id === surface : !owner
  }

  private snapshot(surface?: string): Preset['values'] {
    const values: Preset['values'] = {}
    for (const n of this.doc.nodes) {
      const own = surface ? Object.fromEntries(Object.entries(n.params).filter(([k]) => this.blends(surface, n.id, k))) : { ...n.params }
      if (Object.keys(own).length) values[n.id] = own
    }
    return values
  }

  /** Blend a surface's parameters between its presets, in normalised (slider) space. */
  private morph(surface?: string) {
    const presets = this.pad(surface).presets
    if (!presets.length) return
    const w = this.rawWeights(surface)
    this.morphing = true
    try {
      this.morphAll(presets, w, surface)
    } finally {
      this.morphing = false
    }
  }

  private morphAll(presets: Preset[], w: number[], surface?: string) {
    const extras = this.surfaces.length > 0
    for (const n of this.doc.nodes) {
      for (const p of spec(n.type).params) {
        if (extras && !this.blends(surface, n.id, p.name)) continue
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
    this.emit({ kind: 'scenes' })
    this.emit({ kind: 'surfaces' })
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
    this.doc.scenes = doc.scenes?.length ? structuredClone(doc.scenes) : undefined
    this.doc.sceneFade = typeof doc.sceneFade === 'number' ? doc.sceneFade : undefined
    this.doc.surfaces = doc.surfaces?.length
      ? structuredClone(doc.surfaces).map((s) => ({ ...s, params: s.params.filter((r) => this.getNode(r.node)) }))
      : undefined
    this.emit({ kind: 'surfaces' })
    this.emit({ kind: 'scenes' })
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
