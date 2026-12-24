// Draws what the engine reports (src/engine/telemetry.ts): a level meter on
// every output port, a small scope on every audio cable, and the live grains
// inside each Granulator. Redraws only when a new report has arrived.

import type { Patch, PatchEvent } from '../model/patch'
import { spec } from '../model/specs'
import type { AudioEngine } from '../engine/types'
import type { Telemetry } from '../engine/telemetry'
import { SVG_NS, type Patcher } from './patcher'

/** Meter range in dB. */
const FLOOR_DB = -60
const CEIL_DB = 6
/** How fast the bar falls, per report (~30 a second), and how long a peak mark holds. */
const FALL_DB = 1.5
const HOLD_MS = 1200
/** With no report for this long (audio off), everything reads as silence. */
const STALE_MS = 300

/** How long a grain that ended between reports stays visible as a fading spark. */
const SPARK_MS = 250

const SCOPE_W = 64
const SCOPE_H = 22
const SCOPES_KEY = 'fractal-units.scopes'
/** The larger scope shown while pointing at an output port or a cable. */
const PEEK_W = 160
const PEEK_H = 56

const toDb = (x: number) => (x > 1e-6 ? 20 * Math.log10(x) : -120)
const norm = (db: number) => Math.min(1, Math.max(0, (db - FLOOR_DB) / (CEIL_DB - FLOOR_DB)))

/** An SVG path of a waveform, scaled so quiet signals still show their shape (but not the noise floor). */
function wave(data: Float32Array, biggest: number, w: number, h: number): string {
  const scale = (h / 2 - 2) / Math.max(biggest, 0.1)
  const step = (w - 4) / (data.length - 1)
  let d = ''
  for (let i = 0; i < data.length; i++) d += `${i ? 'L' : 'M'}${(2 + i * step).toFixed(1)},${(h / 2 - data[i] * scale).toFixed(1)}`
  return d
}

interface Meter { bar: HTMLElement; mark: HTMLElement; shown: number; hold: number; holdAt: number }
interface Scope { g: SVGGElement; path: SVGPathElement }
interface Spark { behind: number; pan: number; born: number }

export class Visuals {
  private meters = new Map<string, Meter>() // `${nodeId}:${out}`
  private scopes = new Map<string, Scope>() // cable id
  private grains = new Map<string, HTMLCanvasElement>() // node id
  private sparks = new Map<string, Spark[]>() // node id
  private seen = -1
  private lastReport = 0
  private stale = false
  private scopesOn = localStorage.getItem(SCOPES_KEY) !== 'off'
  private scopeLayer: SVGGElement
  private peek: { box: HTMLElement; path: SVGPathElement; label: HTMLElement; node: string; out: number } | null = null

  constructor(private patch: Patch, private patcher: Patcher, private engine: AudioEngine, private toggle: HTMLButtonElement) {
    this.scopeLayer = patcher.cableLayer.appendChild(document.createElementNS(SVG_NS, 'g'))
    this.scopeLayer.classList.add('scopes')
    patch.on((e) => this.handle(e))
    toggle.hidden = !engine.telemetry
    toggle.onclick = () => this.setScopes(!this.scopesOn)
    this.setScopes(this.scopesOn)
    this.setupPeek()
    requestAnimationFrame(this.frame)
  }

  private setScopes(on: boolean) {
    this.scopesOn = on
    localStorage.setItem(SCOPES_KEY, on ? 'on' : 'off')
    this.toggle.setAttribute('aria-pressed', String(on))
    this.scopeLayer.style.display = on ? '' : 'none'
    this.seen = -1
  }

  private handle(e: PatchEvent) {
    if (e.kind === 'disconnected') {
      this.scopes.get(e.conn.id)?.g.remove()
      this.scopes.delete(e.conn.id)
    } else if (e.kind === 'nodeRemoved') {
      for (const k of [...this.meters.keys()]) if (k.startsWith(e.id + ':')) this.meters.delete(k)
      this.grains.delete(e.id)
      this.sparks.delete(e.id)
    }
  }

  private frame = (now: number) => {
    requestAnimationFrame(this.frame)
    const t = this.engine.telemetry
    if (!t) return
    if (t.version !== this.seen) {
      this.lastReport = now
      this.stale = false
    } else if (!this.stale && now - this.lastReport > STALE_MS) {
      this.stale = true
      t.clear() // bumps the version: draw once more, as silence
    }
    if (t.version === this.seen) return
    this.seen = t.version
    this.drawMeters(t, now)
    if (this.scopesOn) this.drawScopes(t)
    this.drawPeek(t)
    this.drawGrains(t, now)
    this.drawSteps(t)
  }

  // ── sequencer playhead (#41) ──────────────────────────────────────────

  /** Light each sequencer's playing step; its telemetry starts with that step (-1: none yet). */
  private drawSteps(t: Telemetry) {
    for (const node of this.patch.doc.nodes) {
      if (node.type !== 'sequencer') continue
      const data = t.extra(node.id)
      this.patcher.stepGrid(node.id)?.play(data && data.length > 0 ? data[0] : -1)
    }
  }

  // ── meters (#20) ──────────────────────────────────────────────────────

  private meter(nodeId: string, out: number): Meter | null {
    const key = `${nodeId}:${out}`
    const have = this.meters.get(key)
    if (have?.bar.isConnected) return have
    const port = this.patcher.nodeElement(nodeId)?.querySelector(`.port.out[data-index="${out}"]`)
    if (!port) return null
    const box = document.createElement('span')
    box.className = 'meter'
    const bar = box.appendChild(document.createElement('i'))
    const mark = box.appendChild(document.createElement('b'))
    port.insertBefore(box, port.querySelector('.pname'))
    const m = { bar, mark, shown: 0, hold: 0, holdAt: 0 }
    this.meters.set(key, m)
    return m
  }

  private drawMeters(t: Telemetry, now: number) {
    for (const node of this.patch.doc.nodes) {
      const el = this.patcher.nodeElement(node.id)
      const outs = el?.querySelectorAll('.port.out').length ?? 0
      for (let out = 0; out < outs; out++) {
        const m = this.meter(node.id, out)
        if (!m) continue
        const level = t.port(node.id, out)
        const rms = norm(toDb(level?.rms ?? 0))
        const peak = norm(toDb(level?.peak ?? 0))
        // Rise at once, fall gently; with no data at all (audio off) drop straight to zero.
        m.shown = level ? Math.max(rms, m.shown - FALL_DB / (CEIL_DB - FLOOR_DB)) : 0
        if (!level || peak >= m.hold || now - m.holdAt > HOLD_MS) {
          m.hold = peak
          m.holdAt = now
        }
        m.bar.style.width = `${(m.shown * 100).toFixed(1)}%`
        m.mark.style.left = `${(m.hold * 100).toFixed(1)}%`
        m.mark.hidden = m.hold <= 0
        const p = level?.peak ?? 0
        m.bar.parentElement!.dataset.state = p > 1 ? 'over' : p > 0.5 ? 'hot' : ''
        m.bar.parentElement!.title = level ? `peak ${toDb(p).toFixed(1)} dB · rms ${toDb(level.rms).toFixed(1)} dB` : 'silent'
      }
    }
  }

  // ── cable scopes (#18) ────────────────────────────────────────────────

  private scope(cableId: string): Scope {
    const have = this.scopes.get(cableId)
    if (have) return have
    const g = this.scopeLayer.appendChild(document.createElementNS(SVG_NS, 'g'))
    g.classList.add('scope')
    const bg = g.appendChild(document.createElementNS(SVG_NS, 'rect'))
    bg.setAttribute('width', String(SCOPE_W))
    bg.setAttribute('height', String(SCOPE_H))
    bg.setAttribute('rx', '4')
    const path = g.appendChild(document.createElementNS(SVG_NS, 'path'))
    const s = { g, path }
    this.scopes.set(cableId, s)
    return s
  }

  private drawScopes(t: Telemetry) {
    for (const c of this.patch.doc.connections) {
      const ends = this.patcher.cableEnds(c.id)
      if (!ends) continue
      const s = this.scope(c.id)
      const [a, b] = ends
      // Short cables have no room for a scope without covering the port dots.
      const room = Math.hypot(b.x - a.x, b.y - a.y) > SCOPE_W + 36
      s.g.style.display = room ? '' : 'none'
      // The middle of the cable's curve is the middle of its two ends (it's symmetric).
      s.g.setAttribute('transform', `translate(${((a.x + b.x) / 2 - SCOPE_W / 2).toFixed(1)},${((a.y + b.y) / 2 - SCOPE_H / 2).toFixed(1)})`)
      const level = t.port(c.from, c.out)
      const data = level?.scope
      let biggest = 0
      if (data) for (const v of data) biggest = Math.max(biggest, Math.abs(v))
      const silent = biggest < 1e-4
      s.g.classList.toggle('silent', silent)
      this.patcher.cableElement(c.id)?.classList.toggle('silent', silent)
      if (!data || silent) {
        s.path.setAttribute('d', `M2,${SCOPE_H / 2}H${SCOPE_W - 2}`)
        continue
      }
      s.path.setAttribute('d', wave(data, biggest, SCOPE_W, SCOPE_H))
    }
  }

  // ── hover scope: point at an output port or a cable ───────────────────

  private setupPeek() {
    const box = document.createElement('div')
    box.className = 'peek'
    box.hidden = true
    box.innerHTML = `<svg width="${PEEK_W}" height="${PEEK_H}"><line x1="0" x2="${PEEK_W}" y1="${PEEK_H / 2}" y2="${PEEK_H / 2}"/><path/></svg><div class="label"></div>`
    document.body.append(box)
    const path = box.querySelector('path')!
    const label = box.querySelector<HTMLElement>('.label')!
    const root = this.patcher.cableLayer.closest('.canvas')!
    const source = (target: EventTarget | null) => {
      const el = target as Element | null
      const port = el?.closest?.('.port.out') as HTMLElement | null
      if (port) return { node: port.dataset.node!, out: Number(port.dataset.index) }
      const cable = el?.closest?.('path.cable') as SVGPathElement | null
      if (cable?.dataset.from) return { node: cable.dataset.from, out: Number(cable.dataset.out) }
      return null
    }
    root.addEventListener('pointermove', (ev) => {
      const e = ev as PointerEvent
      const src = this.engine.telemetry && !root.classList.contains('patching') ? source(e.target) : null
      if (!src) {
        box.hidden = true
        this.peek = null
        return
      }
      this.peek = { box, path, label, ...src }
      box.hidden = false
      box.style.left = `${Math.min(e.clientX + 14, innerWidth - PEEK_W - 12)}px`
      box.style.top = `${Math.max(8, e.clientY - PEEK_H - 30)}px`
      this.seen = -1
    })
    root.addEventListener('pointerleave', () => {
      box.hidden = true
      this.peek = null
    })
  }

  private drawPeek(t: Telemetry) {
    const p = this.peek
    if (!p) return
    const level = t.port(p.node, p.out)
    const data = level?.scope
    let biggest = 0
    if (data) for (const v of data) biggest = Math.max(biggest, Math.abs(v))
    p.path.setAttribute('d', data && biggest >= 1e-4 ? wave(data, biggest, PEEK_W, PEEK_H) : '')
    const node = this.patch.getNode(p.node)
    const name = node ? `${spec(node.type).label}${p.out ? ` · out ${p.out + 1}` : ''}` : ''
    p.label.textContent = level && biggest >= 1e-4 ? `${name} · peak ${toDb(level.peak).toFixed(1)} dB · rms ${toDb(level.rms).toFixed(1)} dB` : `${name} · silent`
  }

  // ── grain visualiser (#19) ────────────────────────────────────────────

  private drawGrains(t: Telemetry, now: number) {
    for (const node of this.patch.doc.nodes) {
      if (node.type !== 'granulator') continue
      const data = t.extra(node.id)
      const canvas = this.grainCanvas(node.id)
      if (!canvas) continue
      const dpr = window.devicePixelRatio || 1
      const w = canvas.clientWidth
      const h = canvas.clientHeight
      if (canvas.width !== Math.round(w * dpr)) {
        canvas.width = Math.round(w * dpr)
        canvas.height = Math.round(h * dpr)
      }
      const g = canvas.getContext('2d')!
      g.setTransform(dpr, 0, 0, dpr, 0, 0)
      g.clearRect(0, 0, w, h)

      // Time runs right to left: the right edge is now (the write head), further left is further back.
      const { position, spread, size } = node.params
      const range = Math.min(12, Math.max(0.25, (position + spread + size / 1000) * 1.15))
      const x = (behind: number) => w - 3 - (behind / range) * (w - 6)
      const styles = getComputedStyle(canvas)
      const accent = styles.getPropertyValue('--process').trim() || '#c8a26b'
      // Where new grains start: position plus up to `spread` further back.
      g.fillStyle = accent
      g.globalAlpha = 0.12
      g.fillRect(x(position + spread), 0, Math.max(1, x(position) - x(position + spread)), h)
      g.globalAlpha = 0.6
      g.fillRect(w - 3, 0, 1.5, h)

      const y = (pan: number) => 4 + pan * (h - 8)
      const dot = (behind: number, pan: number, r: number, alpha: number) => {
        g.globalAlpha = alpha
        g.beginPath()
        g.arc(Math.max(3, x(behind)), y(pan), r, 0, Math.PI * 2)
        g.fill()
      }

      // Layout from the engine: [live count, (behind, progress, pan)…, ended count, (behind, pan)…]
      const live = data ? data[0] : 0
      const endedAt = 1 + 3 * live
      const ended = data && data.length > endedAt ? data[endedAt] : 0
      const sparks = (this.sparks.get(node.id) ?? []).filter((s) => now - s.born < SPARK_MS)
      for (let k = 0; k < ended; k++) sparks.push({ behind: data![endedAt + 1 + 2 * k], pan: data![endedAt + 2 + 2 * k], born: now })
      this.sparks.set(node.id, sparks)

      for (const s of sparks) dot(s.behind, s.pan, 2, 0.7 * (1 - (now - s.born) / SPARK_MS))
      for (let k = 0; k < live; k++) {
        const env = Math.sin(Math.PI * data![2 + 3 * k]) ** 2
        dot(data![1 + 3 * k], data![3 + 3 * k], 1.5 + 3 * env, 0.25 + 0.75 * env)
      }
      g.globalAlpha = 1
      canvas.title = `${live} grain${live === 1 ? '' : 's'} playing · showing the last ${range.toFixed(2)} s`
    }
  }

  private grainCanvas(nodeId: string): HTMLCanvasElement | null {
    const have = this.grains.get(nodeId)
    if (have?.isConnected) return have
    const el = this.patcher.nodeElement(nodeId)
    if (!el) return null
    const c = document.createElement('canvas')
    c.className = 'grains'
    el.querySelector('.params')!.after(c)
    this.grains.set(nodeId, c)
    return c
  }
}
