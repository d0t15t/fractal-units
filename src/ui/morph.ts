// The morph surface: presets are points on a square; dragging the cursor
// blends every parameter in the patch between them.

import type { Patch, Preset } from '../model/patch'

const HIT = 12 // px
/** The gravity ring's radius in px: 19 at the weakest, 24 at normal, 34 at the strongest. */
const ringRadius = (gravity = 1) => 14 + 10 * Math.sqrt(gravity)
const gravityAt = (radius: number) => ((Math.max(14, radius) - 14) / 10) ** 2
const RING_BAND = 5 // px either side of the ring that grabs it

/** Told about cursor gestures made by hand (not preset drags), e.g. to record them. */
export interface GestureListener {
  down(x: number, y: number): void
  move(x: number, y: number): void
  up(): void
}

export class MorphPad {
  private g: CanvasRenderingContext2D
  private size = 0
  /** Told about hand-made cursor gestures (the recorder, the physics). */
  readonly gestures: GestureListener[] = []
  /** A recorded path to draw faintly under everything, flat x,y pairs. */
  trail: number[] = []

  private observer: ResizeObserver
  private unsubscribe: () => void

  /** `surface`: the id of an extra surface to play; left out, the main one. */
  constructor(
    private canvas: HTMLCanvasElement,
    private patch: Patch,
    readonly surface?: string,
  ) {
    this.g = canvas.getContext('2d')!
    this.observer = new ResizeObserver(() => this.resize())
    this.observer.observe(canvas)
    this.unsubscribe = patch.on((e) => (e.kind === 'presets' || e.kind === 'surfaces') && this.draw())
    this.bind()
  }

  /** Stop listening (the surface was removed). */
  dispose() {
    this.observer.disconnect()
    this.unsubscribe()
  }

  /** This surface's presets and cursor. */
  private get pad() {
    return this.patch.pad(this.surface)
  }

  private resize() {
    const dpr = window.devicePixelRatio || 1
    this.size = this.canvas.clientWidth
    this.canvas.width = this.canvas.height = Math.round(this.size * dpr)
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0)
    this.draw()
  }

  private norm(ev: PointerEvent | MouseEvent) {
    const r = this.canvas.getBoundingClientRect()
    const c = (v: number) => Math.min(1, Math.max(0, v))
    return { x: c((ev.clientX - r.left) / r.width), y: c((ev.clientY - r.top) / r.height) }
  }

  private hit(ev: PointerEvent | MouseEvent): Preset | undefined {
    const p = this.norm(ev)
    // Topmost (last drawn) first.
    return [...this.pad.presets].reverse().find((pr) => Math.hypot(pr.x - p.x, pr.y - p.y) * this.size <= HIT)
  }

  /** The preset whose gravity ring is under the pointer, if any. */
  private hitRing(ev: PointerEvent | MouseEvent): Preset | undefined {
    const p = this.norm(ev)
    return [...this.pad.presets].reverse().find((pr) => {
      const d = Math.hypot(pr.x - p.x, pr.y - p.y) * this.size
      return d > HIT && Math.abs(d - ringRadius(pr.gravity)) <= RING_BAND
    })
  }

  /** Distance in px from a preset to the pointer. */
  private distance(pr: Preset, ev: PointerEvent | MouseEvent) {
    const p = this.norm(ev)
    return Math.hypot(pr.x - p.x, pr.y - p.y) * this.size
  }

  /** A preset whose ring is being dragged: drawn highlighted, with its gravity. */
  private resizing: string | null = null

  private bind() {
    // Each pointer does one thing: drag a preset, resize a ring, or act as a cursor.
    const drags = new Map<number, { preset?: string; ring?: string }>()
    // Pointers acting as cursors, in the order they landed. The first one drives
    // the gesture listeners (recorder, physics); several blend together.
    const fingers = new Map<number, { x: number; y: number }>()
    let primary: number | null = null
    const applyFingers = () => {
      const pts = [...fingers.values()]
      if (!pts.length) return
      // Several fingers blend on the main surface; an extra one follows the first finger.
      if (this.surface) this.patch.setCursor(pts[0].x, pts[0].y, this.surface)
      else this.patch.setTouches(pts)
    }

    this.canvas.addEventListener('pointerdown', (ev) => {
      const hit = this.hit(ev)
      if (hit && ev.altKey) return this.patch.removePreset(hit.id)
      const ring = hit ? undefined : this.hitRing(ev)
      try {
        this.canvas.setPointerCapture(ev.pointerId)
      } catch {
        // A pointer the browser no longer tracks: it still works, just uncaptured.
      }
      drags.set(ev.pointerId, { preset: hit?.id, ring: ring?.id })
      if (ring) {
        this.resizing = ring.id
        this.draw()
        return
      }
      if (hit) return
      const p = this.norm(ev)
      fingers.set(ev.pointerId, p)
      if (primary === null) {
        primary = ev.pointerId
        for (const g of this.gestures) g.down(p.x, p.y)
      }
      applyFingers()
    })
    this.canvas.addEventListener('pointermove', (ev) => {
      const drag = drags.get(ev.pointerId)
      if (!drag) {
        if (!drags.size) this.canvas.style.cursor = this.hit(ev) ? 'grab' : this.hitRing(ev) ? 'nesw-resize' : ''
        return
      }
      const p = this.norm(ev)
      if (drag.ring) {
        const pr = this.pad.presets.find((x) => x.id === drag.ring)
        if (pr) this.patch.setPresetGravity(pr.id, gravityAt(this.distance(pr, ev)))
      } else if (drag.preset) this.patch.movePreset(drag.preset, p.x, p.y)
      else {
        fingers.set(ev.pointerId, p)
        if (ev.pointerId === primary) for (const g of this.gestures) g.move(p.x, p.y)
        applyFingers()
      }
    })
    const end = (ev: PointerEvent) => {
      const drag = drags.get(ev.pointerId)
      if (!drag) return
      drags.delete(ev.pointerId)
      if (drag.ring) {
        this.resizing = null
        this.draw()
      }
      if (!fingers.delete(ev.pointerId)) return
      if (ev.pointerId === primary) {
        // Another finger still down takes over the gesture; the last one up ends it.
        const [next] = fingers
        primary = next ? next[0] : null
        if (next) for (const g of this.gestures) g.move(next[1].x, next[1].y)
        else for (const g of this.gestures) g.up()
      }
      // The fingers still down take over (one finger is a plain cursor again).
      applyFingers()
    }
    this.canvas.addEventListener('pointerup', end)
    this.canvas.addEventListener('pointercancel', end)
    // Scroll over a preset to change its gravity; double-click its ring to reset it.
    this.canvas.addEventListener(
      'wheel',
      (ev) => {
        const pr = this.pad.presets.find((x) => this.distance(x, ev) <= ringRadius(x.gravity) + RING_BAND)
        if (!pr) return
        ev.preventDefault()
        this.patch.setPresetGravity(pr.id, (pr.gravity ?? 1) * Math.exp(-ev.deltaY * 0.002))
      },
      { passive: false },
    )
    this.canvas.addEventListener('dblclick', (ev) => {
      const pr = this.hitRing(ev)
      if (pr) this.patch.setPresetGravity(pr.id, 1)
    })
  }

  draw() {
    const { g, size: s } = this
    if (!s) return
    const css = getComputedStyle(this.canvas)
    const accent = css.getPropertyValue('--accent').trim() || '#c8a26b'
    const ink = css.getPropertyValue('--ink').trim() || '#ddd'
    g.clearRect(0, 0, s, s)

    g.strokeStyle = 'rgba(255,255,255,0.06)'
    g.lineWidth = 1
    for (let i = 1; i < 8; i++) {
      const v = Math.round((i * s) / 8) + 0.5
      g.beginPath()
      g.moveTo(v, 0)
      g.lineTo(v, s)
      g.moveTo(0, v)
      g.lineTo(s, v)
      g.stroke()
    }

    if (this.trail.length >= 4) {
      g.strokeStyle = ink
      g.globalAlpha = 0.18
      g.lineWidth = 1.5
      g.setLineDash([3, 4])
      g.beginPath()
      for (let i = 0; i < this.trail.length; i += 2) {
        const x = this.trail[i] * s
        const y = this.trail[i + 1] * s
        if (i) g.lineTo(x, y)
        else g.moveTo(x, y)
      }
      g.stroke()
      g.setLineDash([])
      g.globalAlpha = 1
    }

    const { presets, cursor } = this.pad
    const weights = this.patch.presetWeights(this.surface)
    presets.forEach((p, i) => {
      const x = p.x * s
      const y = p.y * s
      const w = weights[i]
      g.fillStyle = accent
      g.globalAlpha = 0.08 + w * 0.35
      g.beginPath()
      g.arc(x, y, 14 + w * 40, 0, Math.PI * 2)
      g.fill()
      g.globalAlpha = 1
      // Gravity ring: bigger pulls harder.
      const active = this.resizing === p.id
      g.strokeStyle = accent
      g.globalAlpha = active ? 0.9 : p.gravity && p.gravity !== 1 ? 0.55 : 0.25
      g.lineWidth = active ? 1.5 : 1
      g.setLineDash([2, 3])
      g.beginPath()
      g.arc(x, y, ringRadius(p.gravity), 0, Math.PI * 2)
      g.stroke()
      g.setLineDash([])
      if (active) {
        g.fillStyle = ink
        g.font = '500 10px system-ui, sans-serif'
        g.textAlign = 'center'
        g.textBaseline = 'bottom'
        g.fillText(`×${(p.gravity ?? 1).toFixed(2)}`, x, y - ringRadius(p.gravity) - 3)
      }
      g.globalAlpha = 1
      g.fillStyle = accent
      g.beginPath()
      g.arc(x, y, 7, 0, Math.PI * 2)
      g.fill()
      g.fillStyle = '#111'
      g.font = '600 9px system-ui, sans-serif'
      g.textAlign = 'center'
      g.textBaseline = 'middle'
      g.fillText(String(i + 1), x, y + 0.5)
      if (p.label) {
        // Label on whichever side has room.
        const right = x < s * 0.7
        g.fillStyle = ink
        g.globalAlpha = 0.55 + w * 0.45
        g.font = '500 11px system-ui, sans-serif'
        g.textAlign = right ? 'left' : 'right'
        g.fillText(p.label, x + (right ? 13 : -13), y + 0.5)
        g.globalAlpha = 1
      }
    })

    // Several fingers: a small ring under each, and the cursor at their centre.
    const touches = this.surface ? [] : this.patch.touches
    if (touches.length > 1) {
      g.strokeStyle = ink
      g.globalAlpha = 0.6
      g.lineWidth = 1
      for (const t of touches) {
        g.beginPath()
        g.arc(t.x * s, t.y * s, 12, 0, Math.PI * 2)
        g.moveTo(t.x * s, t.y * s)
        g.lineTo(cursor.x * s, cursor.y * s)
        g.stroke()
      }
      g.globalAlpha = 1
    }

    const cx = cursor.x * s
    const cy = cursor.y * s
    g.strokeStyle = ink
    g.lineWidth = 1.5
    g.beginPath()
    g.arc(cx, cy, 9, 0, Math.PI * 2)
    g.moveTo(cx - 15, cy)
    g.lineTo(cx - 5, cy)
    g.moveTo(cx + 5, cy)
    g.lineTo(cx + 15, cy)
    g.moveTo(cx, cy - 15)
    g.lineTo(cx, cy - 5)
    g.moveTo(cx, cy + 5)
    g.lineTo(cx, cy + 15)
    g.stroke()
  }
}
