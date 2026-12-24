// Undo and redo for patch edits. Each step is a pair of snapshots (before and
// after an edit); undoing applies just the differences between them through
// the normal Patch methods, so engines and UI follow as they do for any edit.
//
// - Edits that come in a quick burst (a slider drag, a module drag) become one step.
// - The morph cursor is performance, not editing: moving it is never a step, and
//   the parameter changes it causes are folded into the current state, so undoing
//   an edit doesn't also throw away where the morph has taken the sound. Only a
//   step that changes the presets (a capture, loading a patch) puts the cursor back.
// - Loading a patch or an example is a step too, so it can be undone.

import type { Patch, PatchDoc, PatchEvent, PatchNode } from './patch'

/** The document as undo sees it. The cursor rides along but never makes a step. */
type Snapshot = PatchDoc

interface Step { before: Snapshot; after: Snapshot }

const LIMIT = 200
/** Edits closer together than this become one step. */
const SETTLE_MS = 400

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
/** The surfaces without their cursors. */
const surfaceContent = (s: Snapshot) => (s.surfaces ?? []).map((x) => ({ ...x, cursor: 0 }))
/** Equal apart from the cursors. */
const sameContent = (a: Snapshot, b: Snapshot) => same({ ...a, cursor: 0, surfaces: surfaceContent(a) }, { ...b, cursor: 0, surfaces: surfaceContent(b) })
const byId = <T extends { id: string }>(list: T[] | undefined) => new Map((list ?? []).map((x) => [x.id, x]))

export class History {
  private past: Step[] = []
  private future: Step[] = []
  private base: Snapshot
  private pending: ReturnType<typeof setTimeout> | null = null
  private applying = false
  private listeners = new Set<() => void>()

  constructor(private patch: Patch) {
    this.base = this.snapshot()
    patch.on((e) => this.handle(e))
  }

  get canUndo() {
    return this.past.length > 0 || this.pending !== null
  }

  get canRedo() {
    return this.future.length > 0 && this.pending === null
  }

  /** Called whenever canUndo / canRedo may have changed. */
  onChange(fn: () => void) {
    this.listeners.add(fn)
  }

  /** Forget everything, e.g. after the patch the app starts with has loaded. */
  reset() {
    this.cancelPending()
    this.past = []
    this.future = []
    this.base = this.snapshot()
    this.changed()
  }

  undo() {
    this.commit()
    const step = this.past.pop()
    if (!step) return
    this.apply(step.after, step.before)
    this.future.push(step)
    this.changed()
  }

  redo() {
    this.commit()
    const step = this.future.pop()
    if (!step) return
    this.apply(step.before, step.after)
    this.past.push(step)
    this.changed()
  }

  /** Turn edits made since the last step into a step now, instead of after they settle. */
  commit() {
    const wasPending = this.pending !== null
    this.cancelPending()
    const now = this.snapshot()
    if (sameContent(now, this.base)) {
      if (wasPending) this.changed()
      return
    }
    this.past.push({ before: this.base, after: now })
    if (this.past.length > LIMIT) this.past.shift()
    this.future = []
    this.base = now
    this.changed()
  }

  private handle(e: PatchEvent) {
    if (this.applying) return
    if (e.kind === 'param' && e.auto) {
      // Moved by the morph surface: part of the current state, not an edit.
      const n = this.base.nodes.find((n) => n.id === e.id)
      if (n) n.params[e.name] = e.value
      this.followCursors()
      return
    }
    // Moving a morph cursor emits 'presets' too, without changing any preset.
    if (
      e.kind === 'presets' &&
      same(this.patch.doc.presets, this.base.presets) &&
      same(surfaceContent(this.patch.doc), surfaceContent(this.base))
    ) {
      this.followCursors()
      return
    }
    this.cancelPending()
    this.pending = setTimeout(() => this.commit(), SETTLE_MS)
    this.changed()
  }

  /** Take every cursor's position into the current state, without making a step. */
  private followCursors() {
    this.base.cursor = { ...this.patch.doc.cursor }
    for (const s of this.base.surfaces ?? []) {
      const now = this.patch.surfaces.find((x) => x.id === s.id)
      if (now) s.cursor = { ...now.cursor }
    }
  }

  private cancelPending() {
    if (this.pending !== null) clearTimeout(this.pending)
    this.pending = null
  }

  private changed() {
    for (const fn of this.listeners) fn()
  }

  private snapshot(): Snapshot {
    const doc = this.patch.serialize()
    return { ...doc, mods: doc.mods ?? [], midi: doc.midi ?? [], surfaces: doc.surfaces ?? [] }
  }

  /** Make the patch go from `from` to `to`, touching only what differs between them. */
  private apply(from: Snapshot, to: Snapshot) {
    this.applying = true
    try {
      applyDoc(this.patch, from, to)
    } finally {
      this.applying = false
    }
    this.cancelPending()
    this.base = this.snapshot()
  }

  /**
   * Take changes that came from elsewhere (another player) into the current
   * state without making them a step. Call `commit()` before making them, so
   * edits of one's own stay separate steps.
   */
  absorb() {
    this.cancelPending()
    this.base = this.snapshot()
    this.changed()
  }
}

/**
 * Make the patch go from `from` to `to` through the normal Patch methods,
 * touching only what differs between them (undo, redo, and documents from
 * other players).
 *
 * `merge`: the patch may have moved on from `from` (someone else's edits
 * arrived meanwhile). Then module positions and values are set only where
 * `to` differs from `from`, so changes made since are kept; otherwise they
 * are made to match `to`.
 */
export function applyDoc(p: Patch, from: Snapshot, to: Snapshot, merge = false) {
  const nodesFrom = byId(from.nodes)
  const nodesTo = byId(to.nodes)
  const connsTo = byId(to.connections)
  const modsTo = byId(to.mods)

  // Removals first (removing a module also removes its cables and routes).
  for (const m of from.mods ?? []) if (!modsTo.has(m.id)) p.removeMod(m.id)
  for (const c of from.connections) if (!connsTo.has(c.id)) p.disconnect(c.id)
  for (const n of from.nodes) if (!nodesTo.has(n.id)) p.removeNode(n.id)

  // Modules that come back keep their ids, so cables, routes and presets find them.
  to.nodes.forEach((n, index) => {
    if (!nodesFrom.has(n.id) && !p.getNode(n.id)) p.addNode(n.type, n.x, n.y, { id: n.id, params: n.params, index, sample: n.sample })
  })

  const connsFrom = byId(from.connections)
  for (const c of to.connections) if (!connsFrom.has(c.id)) p.connect(c.from, c.out, c.to, c.in, c.id)
  const modsFrom = byId(from.mods)
  for (const m of to.mods ?? []) {
    const before = modsFrom.get(m.id)
    if (!before) p.addMod(m.from, m.out, m.to, m.param, m.depth, m.id)
    else if (before.depth !== m.depth) p.setModDepth(m.id, m.depth)
  }

  // Surfaces, then presets (and with them the cursors), before parameters,
  // since they decide which surface blends what, and re-blend.
  if (!same(surfaceContent(from), surfaceContent(to))) p.setSurfaces(to.surfaces)
  if (!same(from.presets, to.presets)) p.setPresets(to.presets, to.cursor)
  // Positions and values last, compared with the patch as it now is.
  for (const n of to.nodes) updateNode(p, n, merge ? nodesFrom.get(n.id) : undefined)
  if (!same(from.midi ?? [], to.midi ?? [])) p.setMidi(to.midi ?? [])
  if (!same(from.meta, to.meta)) p.setMeta(to.meta)
  if (!same(from.motion, to.motion)) p.setMotion(to.motion)
  if (!same(from.physics, to.physics)) p.setPhysics(to.physics)
  if (!same(from.scenes, to.scenes) || from.sceneFade !== to.sceneFade) p.setScenes(to.scenes, to.sceneFade)
}

/** Bring a module to `to`; with `was` (merging), only what changed from `was`. */
function updateNode(p: Patch, to: PatchNode, was?: PatchNode) {
  const now = p.getNode(to.id)
  if (!now) return
  const moved = was ? was.x !== to.x || was.y !== to.y : true
  if (moved && (now.x !== to.x || now.y !== to.y)) p.moveNode(to.id, to.x, to.y)
  if ((!was || !same(was.sample, to.sample)) && !same(now.sample, to.sample)) p.setSample(to.id, to.sample)
  for (const [name, v] of Object.entries(to.params)) {
    if (was && was.params[name] === v) continue
    if (now.params[name] !== v) p.setParam(to.id, name, v)
  }
}
