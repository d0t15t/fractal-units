// Extra morph surfaces: each plays only the parameters given to it, so two
// hands (or two fingers) can blend different parts of the patch at once,
// while the main surface keeps blending everything else.
//
// "assign" works like MIDI learn: while it is on, a click on a parameter in
// the patch gives it to the surface, or takes it back.

import type { Patch } from '../model/patch'
import { spec } from '../model/specs'
import { MorphPad } from './morph'

export class SurfaceList {
  private items = new Map<string, { el: HTMLElement; pad: MorphPad }>()
  private assigning: string | null = null

  constructor(
    private host: HTMLElement,
    private patch: Patch,
    private toast: (text: string) => void,
  ) {
    host.innerHTML = `<div class="surfaces-list"></div><button class="add-surface" title="Add a morph surface that plays only the parameters you give it">+ surface</button>`
    host.querySelector<HTMLButtonElement>('.add-surface')!.onclick = () => this.setAssigning(patch.addSurface().id)

    // While assigning, a click on a parameter gives it to (or takes it from) the surface.
    const pick = (ev: Event) => {
      if (!this.assigning) return
      const wrap = (ev.target as HTMLElement).closest<HTMLElement>('.param-wrap')
      if (!wrap || (ev.target as HTMLElement).closest('.mod')) return
      ev.preventDefault()
      ev.stopPropagation()
      if (ev.type === 'pointerdown') patch.toggleSurfaceParam(this.assigning, wrap.dataset.node!, wrap.dataset.param!)
    }
    for (const type of ['pointerdown', 'click', 'mousedown']) document.addEventListener(type, pick, true)
    document.addEventListener('keydown', (ev) => {
      if (this.assigning && ev.key === 'Escape') this.setAssigning(null)
    })

    patch.on((e) => {
      if (e.kind === 'surfaces') this.render()
      // The patch canvas rebuilds a module's parameters on these, dropping the tags.
      if (e.kind === 'surfaces' || e.kind === 'nodeAdded' || e.kind === 'modAdded' || e.kind === 'modRemoved') this.renderTags()
    })
    this.render()
  }

  private surface(id: string) {
    return this.patch.surfaces.find((s) => s.id === id)
  }

  private render() {
    const list = this.host.querySelector('.surfaces-list')!
    const ids = new Set(this.patch.surfaces.map((s) => s.id))
    for (const [id, item] of this.items) {
      if (ids.has(id)) continue
      item.pad.dispose()
      item.el.remove()
      this.items.delete(id)
    }
    if (this.assigning && !ids.has(this.assigning)) this.setAssigning(null)

    for (const s of this.patch.surfaces) {
      let item = this.items.get(s.id)
      if (!item) item = this.create(s.id)
      item.el.querySelector('.surface-name')!.textContent = s.name
      const owned = s.params.map((r) => this.describe(r.node, r.param)).filter(Boolean)
      item.el.querySelector('.surface-params')!.textContent = owned.length
        ? `plays ${owned.join(', ')}`
        : 'No parameters yet: press assign, then click parameters in the patch.'
      list.append(item.el) // keeps the order of the document
    }
  }

  private create(id: string) {
    const el = document.createElement('div')
    el.className = 'surface'
    el.dataset.surface = id
    el.innerHTML = `
      <div class="surface-head">
        <span class="surface-name" title="Double-click to rename"></span>
        <button class="assign" title="Click parameters in the patch to give them to this surface (Esc finishes)">assign</button>
        <button class="capture" title="Store this surface's parameters as a preset at its cursor">capture</button>
        <button class="remove" title="Remove this surface: its parameters go back to the main one">×</button>
      </div>
      <canvas class="surface-pad"></canvas>
      <p class="surface-params"></p>`
    const pad = new MorphPad(el.querySelector('canvas')!, this.patch, id)
    const button = (sel: string) => el.querySelector<HTMLButtonElement>(sel)!
    button('.assign').onclick = () => this.setAssigning(this.assigning === id ? null : id)
    button('.capture').onclick = () => {
      if (!this.surface(id)?.params.length) return this.toast('Give this surface some parameters first: press assign, then click them.')
      this.patch.capturePreset(id)
    }
    button('.remove').onclick = () => this.patch.removeSurface(id)
    el.querySelector<HTMLElement>('.surface-name')!.ondblclick = () => {
      const name = prompt('Surface name', this.surface(id)?.name)
      if (name) this.patch.renameSurface(id, name)
    }
    const item = { el, pad }
    this.items.set(id, item)
    return item
  }

  /** "Granulator pitch", for the list under a surface. */
  private describe(node: string, param: string) {
    const n = this.patch.getNode(node)
    if (!n) return ''
    const sp = spec(n.type)
    return `${sp.label} ${sp.params.find((p) => p.name === param)?.label ?? param}`
  }

  private setAssigning(id: string | null) {
    this.assigning = id
    document.body.classList.toggle('surface-assign', id !== null)
    for (const [sid, item] of this.items) {
      item.el.classList.toggle('assigning', sid === id)
      const b = item.el.querySelector<HTMLButtonElement>('.assign')!
      b.classList.toggle('on', sid === id)
      b.textContent = sid === id ? 'done' : 'assign'
    }
    const s = id ? this.surface(id) : undefined
    if (s) this.toast(`Click parameters in the patch to give them to "${s.name}"; click one again to give it back. Esc finishes.`)
  }

  /** A small tag naming the surface on each parameter it plays. */
  private renderTags() {
    for (const el of document.querySelectorAll('.surface-tag')) el.remove()
    for (const s of this.patch.surfaces) {
      for (const r of s.params) {
        const label = document.querySelector(`.param-wrap[data-node="${r.node}"][data-param="${r.param}"] .plabel`)
        if (!label) continue
        const tag = document.createElement('span')
        tag.className = 'surface-tag'
        tag.textContent = s.name.length > 12 ? `${s.name.slice(0, 11)}…` : s.name
        tag.title = `Played by the surface "${s.name}", not the main one`
        label.append(tag)
      }
    }
  }
}
