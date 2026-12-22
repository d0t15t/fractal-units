// The patch document: the single source of truth. The UI changes it only
// through these methods; the engine and the UI both listen to its events.
// Everything here is plain, JSON-serialisable data.

import { spec } from './specs'
import { clampParam, fromNorm, toNorm } from './params'

export interface PatchNode { id: string; type: string; x: number; y: number; params: Record<string, number> }
export interface Connection { id: string; from: string; out: number; to: string; in: number }
/** A snapshot of parameter values placed at a point (0..1, 0..1) on the morph surface. */
export interface Preset { id: string; x: number; y: number; values: Record<string, Record<string, number>>; label?: string }
/** A title and a few lines about what the patch does and what to try. */
export interface PatchMeta { title: string; notes: string }
export interface PatchDoc {
  version: 1
  nodes: PatchNode[]
  connections: Connection[]
  presets: Preset[]
  cursor: { x: number; y: number }
  meta?: PatchMeta
}

export type PatchEvent =
  | { kind: 'nodeAdded'; node: PatchNode }
  | { kind: 'nodeRemoved'; id: string }
  | { kind: 'nodeMoved'; id: string }
  | { kind: 'connected'; conn: Connection }
  | { kind: 'disconnected'; conn: Connection }
  | { kind: 'param'; id: string; name: string; value: number }
  | { kind: 'presets' }
  | { kind: 'meta' }

type Listener = (e: PatchEvent) => void

const uid = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 8)}`

export const emptyDoc = (): PatchDoc => ({ version: 1, nodes: [], connections: [], presets: [], cursor: { x: 0.5, y: 0.5 } })

export class Patch {
  doc: PatchDoc = emptyDoc()
  private listeners = new Set<Listener>()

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

  addNode(type: string, x: number, y: number, opts: { id?: string; params?: Record<string, number> } = {}): PatchNode {
    const s = spec(type)
    const params: Record<string, number> = {}
    for (const p of s.params) params[p.name] = clampParam(p, opts.params?.[p.name] ?? p.default)
    const node: PatchNode = { id: opts.id ?? uid(type), type, x, y, params }
    this.doc.nodes.push(node)
    this.emit({ kind: 'nodeAdded', node })
    return node
  }

  removeNode(id: string) {
    for (const c of this.doc.connections.filter((c) => c.from === id || c.to === id)) this.disconnect(c.id)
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

  setParam(id: string, name: string, value: number) {
    const n = this.getNode(id)
    const p = n && spec(n.type).params.find((p) => p.name === name)
    if (!n || !p) return
    const v = clampParam(p, value)
    if (n.params[name] === v) return
    n.params[name] = v
    this.emit({ kind: 'param', id, name, value: v })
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

  setMeta(meta: PatchMeta | undefined) {
    this.doc.meta = meta ? { ...meta } : undefined
    this.emit({ kind: 'meta' })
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
  }

  load(doc: PatchDoc) {
    this.clear()
    for (const n of doc.nodes ?? []) {
      try {
        this.addNode(n.type, n.x, n.y, { id: n.id, params: n.params })
      } catch (err) {
        console.warn('Skipping node', n, err)
      }
    }
    for (const c of doc.connections ?? []) this.connect(c.from, c.out, c.to, c.in, c.id)
    this.doc.presets = structuredClone(doc.presets ?? [])
    this.doc.cursor = { ...(doc.cursor ?? { x: 0.5, y: 0.5 }) }
    this.doc.meta = doc.meta ? { ...doc.meta } : undefined
    this.emit({ kind: 'presets' })
    this.emit({ kind: 'meta' })
  }

  serialize(): PatchDoc {
    return structuredClone(this.doc)
  }
}
