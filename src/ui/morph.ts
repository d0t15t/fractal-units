// The morph surface: presets are points on a square; dragging the cursor
// blends every parameter in the patch between them.

import type { Patch, Preset } from '../model/patch'

const HIT = 12 // px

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

  constructor(private canvas: HTMLCanvasElement, private patch: Patch) {
    this.g = canvas.getContext('2d')!
    new ResizeObserver(() => this.resize()).observe(canvas)
    patch.on((e) => e.kind === 'presets' && this.draw())
    this.bind()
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

  private hit(ev: PointerEvent): Preset | undefined {
    const p = this.norm(ev)
    // Topmost (last drawn) first.
    return [...this.patch.doc.presets].reverse().find((pr) => Math.hypot(pr.x - p.x, pr.y - p.y) * this.size <= HIT)
  }

  private bind() {
    let dragging: { preset?: string } | null = null
    this.canvas.addEventListener('pointerdown', (ev) => {
      const hit = this.hit(ev)
      if (hit && ev.altKey) return this.patch.removePreset(hit.id)
      this.canvas.setPointerCapture(ev.pointerId)
      dragging = { preset: hit?.id }
      if (!hit) {
        const p = this.norm(ev)
        for (const g of this.gestures) g.down(p.x, p.y)
        this.patch.setCursor(p.x, p.y)
      }
    })
    this.canvas.addEventListener('pointermove', (ev) => {
      if (!dragging) return
      const p = this.norm(ev)
      if (dragging.preset) this.patch.movePreset(dragging.preset, p.x, p.y)
      else {
        for (const g of this.gestures) g.move(p.x, p.y)
        this.patch.setCursor(p.x, p.y)
      }
    })
    const end = () => {
      if (dragging && !dragging.preset) for (const g of this.gestures) g.up()
      dragging = null
    }
    this.canvas.addEventListener('pointerup', end)
    this.canvas.addEventListener('pointercancel', end)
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

    const { presets, cursor } = this.patch.doc
    const weights = this.patch.presetWeights()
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
