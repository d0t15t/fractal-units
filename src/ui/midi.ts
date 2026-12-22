// MIDI control: map knobs and faders (CC messages) to parameters or to the
// morph cursor. The mappings live in the patch; this side talks to Web MIDI.
//
// The MIDI button asks for access the first time (browsers show a prompt),
// then toggles learn mode: click a parameter (or a morph axis), move a
// control, done. Backspace removes the selected target's mapping.

import { sameTarget, type MidiTarget, type Patch } from '../model/patch'
import { spec } from '../model/specs'
import { fromNorm } from '../model/params'


export class MidiControls {
  private access: MIDIAccess | null = null
  private learning = false
  private selected: MidiTarget | null = null

  constructor(
    private patch: Patch,
    private button: HTMLButtonElement,
    private axes: HTMLElement,
    private toast: (text: string) => void,
  ) {
    button.onclick = () => (this.access ? this.setLearning(!this.learning) : this.enable())
    if (!('requestMIDIAccess' in navigator)) {
      button.disabled = true
      button.title = 'This browser has no Web MIDI (try Chrome, Edge or Firefox)'
    }
    this.renderAxes()

    // In learn mode a click on a parameter selects it instead of changing it.
    const pick = (ev: Event) => {
      if (!this.learning) return
      const wrap = (ev.target as HTMLElement).closest<HTMLElement>('.param-wrap')
      if (!wrap || (ev.target as HTMLElement).closest('.mod')) return
      ev.preventDefault()
      ev.stopPropagation()
      if (ev.type === 'pointerdown') this.select({ node: wrap.dataset.node!, param: wrap.dataset.param! })
    }
    for (const type of ['pointerdown', 'click', 'mousedown']) document.addEventListener(type, pick, true)
    document.addEventListener('keydown', (ev) => {
      if (!this.learning) return
      if (ev.key === 'Escape') this.setLearning(false)
      if ((ev.key === 'Backspace' || ev.key === 'Delete') && this.selected) {
        ev.preventDefault()
        this.patch.unmapMidi(this.selected)
      }
    })
    patch.on((e) => {
      if (e.kind === 'surfaces') this.renderAxes()
      if (e.kind === 'midi' || e.kind === 'nodeAdded' || e.kind === 'modAdded' || e.kind === 'modRemoved' || e.kind === 'surfaces') this.renderBadges()
    })
    this.refresh()
  }

  private async enable() {
    try {
      this.access = await navigator.requestMIDIAccess()
    } catch (err) {
      this.toast(`MIDI is not available: ${(err as Error).message}`)
      return
    }
    this.access.onstatechange = () => this.attach()
    this.attach()
    this.setLearning(true)
  }

  private attach() {
    if (!this.access) return
    for (const input of this.access.inputs.values()) input.onmidimessage = (ev) => ev.data && this.handle(ev.data)
    this.refresh()
  }

  private setLearning(on: boolean) {
    this.learning = on
    if (!on) this.select(null)
    document.body.classList.toggle('midi-learn', on)
    if (on) this.toast('MIDI learn: click a parameter, then move a control. Backspace unmaps, Esc finishes.')
    this.refresh()
  }

  private select(target: MidiTarget | null) {
    this.selected = target
    for (const el of document.querySelectorAll('.midi-selected')) el.classList.remove('midi-selected')
    if (target) this.elementFor(target)?.classList.add('midi-selected')
  }

  /** Buttons for each morph cursor's axes: the main surface's, then each extra one's. */
  private renderAxes() {
    const surfaces = this.patch.surfaces
    this.axes.innerHTML = `<span>MIDI learn:</span><button data-axis="x">morph X</button><button data-axis="y">morph Y</button>`
    for (const s of surfaces) {
      for (const axis of ['x', 'y']) {
        const b = document.createElement('button')
        b.dataset.axis = axis
        b.dataset.surface = s.id
        b.textContent = `${s.name} ${axis.toUpperCase()}`
        this.axes.append(b)
      }
    }
    for (const b of this.axes.querySelectorAll<HTMLButtonElement>('button')) {
      const surface = b.dataset.surface
      b.onclick = () => this.select({ cursor: b.dataset.axis as 'x' | 'y', ...(surface ? { surface } : {}) })
    }
  }

  private describe(t: MidiTarget) {
    if (!('cursor' in t)) return t.param
    const s = t.surface && this.patch.surfaces.find((s) => s.id === t.surface)
    return `${s ? s.name : 'morph'} ${t.cursor.toUpperCase()}`
  }

  private elementFor(t: MidiTarget): HTMLElement | null {
    if ('cursor' in t) {
      const which = t.surface ? `[data-surface="${t.surface}"]` : ':not([data-surface])'
      return this.axes.querySelector(`[data-axis="${t.cursor}"]${which}`)
    }
    return document.querySelector(`.param-wrap[data-node="${t.node}"][data-param="${t.param}"]`)
  }

  private refresh() {
    const inputs = this.access ? [...this.access.inputs.values()] : []
    this.button.classList.toggle('on', this.learning)
    this.button.textContent = !this.access ? 'MIDI' : this.learning ? 'MIDI · learning' : `MIDI · ${inputs.length} in`
    if (this.access) this.button.title = inputs.length ? `Inputs: ${inputs.map((i) => i.name).join(', ')}. Click to learn.` : 'No MIDI inputs connected'
    else if (!this.button.disabled) this.button.title = 'Use a MIDI controller (asks for permission)'
    this.axes.hidden = !this.learning
    this.renderBadges()
  }

  /** Small "CC 21" tags on mapped parameters and axes. */
  private renderBadges() {
    for (const el of document.querySelectorAll('.cc-tag')) el.remove()
    for (const m of this.patch.midi) {
      const host = this.elementFor(m.target)
      const where = host?.classList.contains('param-wrap') ? host.querySelector('.plabel') : host
      if (!where) continue
      const tag = document.createElement('span')
      tag.className = 'cc-tag'
      tag.textContent = `CC${m.cc}`
      tag.title = `MIDI CC ${m.cc}${m.channel >= 0 ? ` on channel ${m.channel + 1}` : ''}`
      where.append(tag)
    }
    if (this.selected) this.elementFor(this.selected)?.classList.add('midi-selected')
  }

  /** Handle one MIDI message (public so it can be driven from tests). */
  handle(data: Uint8Array | number[]) {
    const [status, cc, value] = data
    if ((status & 0xf0) !== 0xb0 || cc === undefined || value === undefined) return
    const channel = status & 0x0f
    if (this.learning && this.selected) {
      this.patch.mapMidi(cc, channel, this.selected)
      this.toast(`CC ${cc} → ${this.describe(this.selected)}`)
      this.select(null)
      return
    }
    const n = value / 127
    for (const m of this.patch.midi) {
      if (m.cc !== cc || (m.channel >= 0 && m.channel !== channel)) continue
      const t = m.target
      if ('cursor' in t) {
        const c = this.patch.pad(t.surface).cursor
        this.patch.setCursor(t.cursor === 'x' ? n : c.x, t.cursor === 'y' ? n : c.y, t.surface)
      } else {
        const node = this.patch.getNode(t.node)
        const p = node && spec(node.type).params.find((p) => p.name === t.param)
        if (p) this.patch.setParam(t.node, t.param, fromNorm(p, n))
      }
    }
  }

  /** Whether `target` currently has a mapping (for tests). */
  mapped(target: MidiTarget) {
    return this.patch.midi.some((m) => sameTarget(m.target, target))
  }
}
