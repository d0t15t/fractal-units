// Cursor physics: flick the morph cursor and it keeps going. In "drift" it
// slows with friction and bounces off the edges; in "orbit" every preset also
// pulls on it like gravity, so it can circle a preset or swing between them.
// Grabbing the cursor stops it.

import type { Patch, Physics } from '../model/patch'
import type { GestureListener, MorphPad } from './morph'

export interface Body { x: number; y: number; vx: number; vy: number }

const MAX_SPEED = 3 // surface widths per second
const RESTITUTION = 0.8 // speed kept when bouncing off an edge
const GRAVITY = 0.05
const SOFTENING = 0.04 // keeps the pull finite right on top of a preset
const FLICK_WINDOW = 100 // ms of pointer history used to measure a flick
const STILL_SPEED = 0.004
const STILL_FRAMES = 30

export const DEFAULT_PHYSICS: Physics = { mode: 'off', friction: 0.35 }

/** Advance `b` by `dt` seconds. Pure, so it can be tested without a screen. */
export function step(b: Body, dt: number, physics: Physics, presets: { x: number; y: number; gravity?: number }[]) {
  if (physics.mode === 'orbit') {
    for (const p of presets) {
      const dx = p.x - b.x
      const dy = p.y - b.y
      const r2 = dx * dx + dy * dy + SOFTENING * SOFTENING
      const k = ((GRAVITY * (p.gravity ?? 1)) / (r2 * Math.sqrt(r2))) * dt
      b.vx += dx * k
      b.vy += dy * k
    }
  }
  // friction 0 keeps all speed; 1 loses 98% of it per second.
  const keep = Math.pow(1 - physics.friction * 0.98, dt)
  b.vx *= keep
  b.vy *= keep
  const speed = Math.hypot(b.vx, b.vy)
  if (speed > MAX_SPEED) {
    b.vx *= MAX_SPEED / speed
    b.vy *= MAX_SPEED / speed
  }
  b.x += b.vx * dt
  b.y += b.vy * dt
  if (b.x < 0 || b.x > 1) {
    b.x = b.x < 0 ? -b.x : 2 - b.x
    b.vx *= -RESTITUTION
  }
  if (b.y < 0 || b.y > 1) {
    b.y = b.y < 0 ? -b.y : 2 - b.y
    b.vy *= -RESTITUTION
  }
  b.x = Math.min(1, Math.max(0, b.x))
  b.y = Math.min(1, Math.max(0, b.y))
}

export class CursorPhysics implements GestureListener {
  private history: { t: number; x: number; y: number }[] = []
  private body: Body | null = null
  private raf = 0
  private last = 0
  private still = 0
  private mode: HTMLSelectElement
  private friction: HTMLInputElement

  /** `busy` is true while something else drives the cursor (a recorded loop). */
  constructor(host: HTMLElement, private patch: Patch, pad: MorphPad, private busy: () => boolean) {
    host.innerHTML = `
      <label title="What the cursor does when you let go of it">after a flick
        <select class="mode"><option value="off">stop</option><option value="drift">drift</option><option value="orbit">orbit presets</option></select>
      </label>
      <label class="fr" title="How quickly it slows down">friction <input class="friction" type="range" min="0" max="1" step="0.01"></label>`
    this.mode = host.querySelector('.mode')!
    this.friction = host.querySelector('.friction')!
    const save = () => this.patch.setPhysics({ mode: this.mode.value as Physics['mode'], friction: Number(this.friction.value) })
    this.mode.onchange = save
    this.friction.oninput = save
    pad.gestures.push(this)
    patch.on((e) => {
      if (e.kind !== 'physics') return
      if (this.settings.mode === 'off') this.stop()
      this.refresh(host)
    })
    this.refresh(host)
  }

  private get settings(): Physics {
    return this.patch.doc.physics ?? DEFAULT_PHYSICS
  }

  private refresh(host: HTMLElement) {
    this.mode.value = this.settings.mode
    this.friction.value = String(this.settings.friction)
    host.querySelector<HTMLElement>('.fr')!.hidden = this.settings.mode === 'off'
  }

  /** Whether the cursor is moving on its own (for tests and the console). */
  get moving() {
    return this.body !== null
  }

  /** Throw the cursor from where it is (for tests and the console). */
  fling(vx: number, vy: number) {
    const { x, y } = this.patch.doc.cursor
    this.body = { x, y, vx, vy }
    this.still = 0
    this.last = performance.now()
    cancelAnimationFrame(this.raf)
    this.raf = requestAnimationFrame(this.tick)
  }

  stop() {
    cancelAnimationFrame(this.raf)
    this.body = null
  }

  down(x: number, y: number) {
    this.stop()
    this.history = [{ t: performance.now(), x, y }]
  }

  move(x: number, y: number) {
    const t = performance.now()
    this.history.push({ t, x, y })
    while (this.history.length > 2 && t - this.history[0].t > FLICK_WINDOW) this.history.shift()
  }

  up() {
    const h = this.history
    this.history = []
    if (this.settings.mode === 'off' || this.busy() || h.length < 2) return
    const a = h[0]
    const b = h[h.length - 1]
    // Held still before letting go: no flick.
    if (performance.now() - b.t > 80) return
    const dt = (b.t - a.t) / 1000
    if (dt < 0.01) return
    this.fling((b.x - a.x) / dt, (b.y - a.y) / dt)
  }

  private tick = () => {
    const b = this.body
    if (!b || this.busy() || this.settings.mode === 'off') return this.stop()
    const now = performance.now()
    const dt = Math.min(0.05, (now - this.last) / 1000)
    this.last = now
    step(b, dt, this.settings, this.patch.doc.presets)
    this.patch.setCursor(b.x, b.y)
    this.still = Math.hypot(b.vx, b.vy) < STILL_SPEED ? this.still + 1 : 0
    if (this.still > STILL_FRAMES) return this.stop()
    this.raf = requestAnimationFrame(this.tick)
  }
}
