// Scenes: named snapshots of every parameter. Recalling one crossfades the
// patch to it over the fade time, blending in slider (normalised) space like
// the morph surface. Recalls are playing, not editing, so they're never undo
// steps; capturing, renaming and deleting scenes are.

import type { Patch, Scene } from '../model/patch'
import { spec } from '../model/specs'
import { fromNorm, toNorm, type ParamSpec } from '../model/params'

const DEFAULT_FADE = 2

interface Lane { node: string; p: ParamSpec; from: number; to: number }

export class Scenes {
  private list: HTMLElement
  private fadeInput: HTMLInputElement
  private fadeLabel: HTMLElement
  /** The scene last recalled, and the crossfade in progress. */
  private active: string | null = null
  private fading: { lanes: Lane[]; start: number; dur: number; raf: number } | null = null

  constructor(host: HTMLElement, private patch: Patch) {
    host.innerHTML = `
      <div class="scene-list"></div>
      <div class="scene-row">
        <button class="add" title="Snapshot every parameter as a new scene">+ scene</button>
        <label class="fade" title="How long recalling a scene takes (0 switches at once)">fade
          <input type="range" min="0" max="10" step="0.1" />
          <span></span>
        </label>
      </div>`
    this.list = host.querySelector('.scene-list')!
    this.fadeInput = host.querySelector('.fade input')!
    this.fadeLabel = host.querySelector('.fade span')!
    host.querySelector<HTMLButtonElement>('.add')!.onclick = () => patch.addScene()
    this.fadeInput.oninput = () => patch.setSceneFade(Number(this.fadeInput.value))

    // 1–9 recall scenes, unless you're typing somewhere.
    document.addEventListener('keydown', (ev) => {
      if (ev.metaKey || ev.ctrlKey || ev.altKey || !/^[1-9]$/.test(ev.key)) return
      const t = ev.target as HTMLElement
      if (t.isContentEditable || t instanceof HTMLTextAreaElement || (t instanceof HTMLInputElement && t.type !== 'range')) return
      const scene = this.patch.scenes[Number(ev.key) - 1]
      if (!scene) return
      ev.preventDefault()
      this.recall(scene.id)
    })

    patch.on((e) => {
      if (e.kind === 'scenes') this.render()
    })
    this.render()
  }

  get fade(): number {
    return this.patch.doc.sceneFade ?? DEFAULT_FADE
  }

  /** Crossfade every parameter the scene knows to its value there. */
  recall(id: string) {
    const scene = this.patch.scenes.find((s) => s.id === id)
    if (!scene) return
    this.stop()
    this.active = id
    const lanes = this.lanes(scene)
    const dur = this.fade * 1000
    if (dur <= 0 || !lanes.length) {
      this.apply(lanes, 1)
      this.render()
      return
    }
    const fading = { lanes, start: performance.now(), dur, raf: 0 }
    const tick = (now: number) => {
      const t = Math.min(1, (now - fading.start) / fading.dur)
      this.apply(lanes, t * t * (3 - 2 * t)) // smoothstep: eases in and out
      this.progress(t)
      if (t < 1) fading.raf = requestAnimationFrame(tick)
      else {
        this.fading = null
        this.render()
      }
    }
    this.fading = fading
    fading.raf = requestAnimationFrame(tick)
    this.render()
  }

  private stop() {
    if (this.fading) cancelAnimationFrame(this.fading.raf)
    this.fading = null
  }

  private lanes(scene: Scene): Lane[] {
    const lanes: Lane[] = []
    for (const [node, values] of Object.entries(scene.values)) {
      const n = this.patch.getNode(node)
      if (!n) continue
      for (const p of spec(n.type).params) {
        const to = values[p.name]
        if (to === undefined) continue
        const from = toNorm(p, n.params[p.name])
        const target = toNorm(p, to)
        if (Math.abs(target - from) > 1e-6) lanes.push({ node, p, from, to: target })
      }
    }
    return lanes
  }

  private apply(lanes: Lane[], t: number) {
    this.patch.perform(() => {
      for (const l of lanes) this.patch.setParam(l.node, l.p.name, fromNorm(l.p, l.from + (l.to - l.from) * t))
    })
  }

  private progress(t: number) {
    const btn = this.list.querySelector<HTMLElement>(`[data-scene="${this.active}"]`)
    btn?.style.setProperty('--progress', `${Math.round(t * 100)}%`)
  }

  private render() {
    const scenes = this.patch.scenes
    if (this.active && !scenes.some((s) => s.id === this.active)) this.active = null
    this.list.replaceChildren(
      ...scenes.map((s, i) => {
        const b = document.createElement('button')
        b.className = 'scene'
        b.dataset.scene = s.id
        b.classList.toggle('active', s.id === this.active)
        b.classList.toggle('fading', s.id === this.active && !!this.fading)
        b.innerHTML = `<span class="num"></span><span class="name"></span>`
        b.querySelector('.num')!.textContent = i < 9 ? String(i + 1) : ''
        b.querySelector('.name')!.textContent = s.name
        b.title = `${i < 9 ? `${i + 1}: ` : ''}recall · Shift-click: overwrite with the current settings · double-click: rename · Alt-click: delete`
        b.onclick = (ev) => {
          if (ev.altKey) this.patch.removeScene(s.id)
          else if (ev.shiftKey) this.patch.updateScene(s.id)
          else this.recall(s.id)
        }
        b.ondblclick = () => {
          const name = prompt('Scene name', s.name)
          if (name) this.patch.renameScene(s.id, name)
        }
        return b
      }),
    )
    this.list.hidden = !scenes.length
    this.fadeInput.value = String(this.fade)
    this.fadeLabel.textContent = this.fade ? `${this.fade.toFixed(1)} s` : 'cut'
  }
}
