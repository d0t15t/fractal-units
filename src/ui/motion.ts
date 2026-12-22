// Morph recording: arm, then make one cursor gesture on the morph surface;
// when you let go it plays back as a loop. Grabbing the cursor while it plays
// takes over until you let go again.

import type { Motion, Patch } from '../model/patch'
import type { GestureListener, MorphPad } from './morph'

const SPEEDS = [0.25, 0.5, 1, 2, 4]
const MIN_DURATION = 0.2 // seconds; shorter gestures are treated as a click

type State = 'idle' | 'armed' | 'recording' | 'playing'

const r3 = (n: number) => Math.round(n * 1000) / 1000

export class MotionControls implements GestureListener {
  private state: State = 'idle'
  private points: number[] = []
  private t0 = 0
  private playStart = 0
  private held = false // the user is holding the cursor
  private raf = 0
  private rec: HTMLButtonElement
  private play: HTMLButtonElement
  private speed: HTMLSelectElement
  private clear: HTMLButtonElement
  private status: HTMLElement

  constructor(host: HTMLElement, private patch: Patch, private pad: MorphPad) {
    host.innerHTML = `
      <button class="rec" title="Record a gesture: arm, then drag the cursor once. Letting go starts the loop.">● rec</button>
      <button class="play">▶ play</button>
      <select class="speed" title="Playback speed">${SPEEDS.map((s) => `<option value="${s}">${s}×</option>`).join('')}</select>
      <button class="clear" title="Delete the recording">clear</button>
      <span class="status"></span>`
    const q = <T extends HTMLElement>(s: string) => host.querySelector<T>(s)!
    this.rec = q('.rec')
    this.play = q('.play')
    this.speed = q('.speed')
    this.clear = q('.clear')
    this.status = q('.status')

    this.rec.onclick = () => this.set(this.state === 'armed' ? 'idle' : 'armed')
    this.play.onclick = () => this.set(this.state === 'playing' ? 'idle' : 'playing')
    this.clear.onclick = () => this.patch.setMotion(undefined)
    this.speed.onchange = () => {
      const m = this.patch.doc.motion
      if (!m) return
      // Keep the loop where it is when the speed changes.
      const phase = this.phase(m)
      this.patch.setMotion({ ...m, speed: Number(this.speed.value) })
      this.playStart = performance.now() - (phase / Number(this.speed.value)) * 1000
    }
    pad.gestures.push(this)
    patch.on((e) => {
      if (e.kind !== 'motion') return
      if (this.state === 'playing' && !this.patch.doc.motion) this.set('idle')
      this.refresh()
    })
    this.refresh()
  }

  /** Whether a loop is playing (for tests and the console). */
  get playing() {
    return this.state === 'playing'
  }

  private set(state: State) {
    if (state === 'playing' && !this.patch.doc.motion) state = 'idle'
    cancelAnimationFrame(this.raf)
    this.state = state
    if (state === 'playing') {
      this.playStart = performance.now()
      this.tick()
    }
    this.refresh()
  }

  private refresh() {
    const m = this.patch.doc.motion
    this.rec.classList.toggle('on', this.state === 'armed' || this.state === 'recording')
    this.rec.textContent = this.state === 'armed' ? '● armed' : this.state === 'recording' ? '● recording' : '● rec'
    this.play.disabled = !m
    this.play.textContent = this.state === 'playing' ? '■ stop' : '▶ play'
    this.clear.disabled = !m
    this.speed.value = String(m?.speed ?? 1)
    this.status.textContent =
      this.state === 'armed' ? 'drag the cursor' : m ? `${m.duration.toFixed(1)} s loop` : ''
    this.pad.trail = this.state === 'recording' ? this.trailOf(this.points) : m ? this.trailOf(m.points) : []
    this.pad.draw()
  }

  private trailOf(points: number[]): number[] {
    const out: number[] = []
    for (let i = 0; i < points.length; i += 3) out.push(points[i + 1], points[i + 2])
    return out
  }

  // ── gestures from the pad ──────────────────────────────────────────────

  down(x: number, y: number) {
    this.held = true
    if (this.state !== 'armed') return
    this.state = 'recording'
    this.t0 = performance.now()
    this.points = [0, r3(x), r3(y)]
    this.refresh()
  }

  move(x: number, y: number) {
    if (this.state !== 'recording') return
    this.points.push(r3((performance.now() - this.t0) / 1000), r3(x), r3(y))
    if (this.points.length % 30 === 0) this.refresh() // grow the trail as you draw
  }

  up() {
    this.held = false
    if (this.state !== 'recording') return
    const duration = (performance.now() - this.t0) / 1000
    if (duration < MIN_DURATION || this.points.length < 6) {
      this.set('armed')
      return
    }
    // Hold the last position until the loop wraps.
    const n = this.points.length
    this.points.push(r3(duration), this.points[n - 2], this.points[n - 1])
    this.patch.setMotion({ points: this.points, duration: r3(duration), speed: this.patch.doc.motion?.speed ?? 1 })
    this.points = []
    this.set('playing')
  }

  // ── playback ───────────────────────────────────────────────────────────

  private phase(m: Motion): number {
    return (((performance.now() - this.playStart) / 1000) * m.speed) % m.duration
  }

  private tick = () => {
    const m = this.patch.doc.motion
    if (this.state !== 'playing' || !m) return
    if (!this.held) {
      const [x, y] = positionAt(m, this.phase(m))
      this.patch.setCursor(x, y)
    }
    this.raf = requestAnimationFrame(this.tick)
  }
}

/** The cursor position `t` seconds into a recording, interpolated between points. */
export function positionAt(m: Motion, t: number): [number, number] {
  const p = m.points
  const n = p.length / 3
  if (n === 0) return [0.5, 0.5]
  // Binary search for the last point at or before t.
  let lo = 0
  let hi = n - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (p[mid * 3] <= t) lo = mid
    else hi = mid - 1
  }
  if (lo >= n - 1) return [p[lo * 3 + 1], p[lo * 3 + 2]]
  const ta = p[lo * 3]
  const tb = p[lo * 3 + 3]
  const k = tb > ta ? (t - ta) / (tb - ta) : 0
  return [p[lo * 3 + 1] + (p[lo * 3 + 4] - p[lo * 3 + 1]) * k, p[lo * 3 + 2] + (p[lo * 3 + 5] - p[lo * 3 + 2]) * k]
}
