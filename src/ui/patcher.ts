// The patch canvas: draggable module boxes, cables drawn in SVG.
// Drag from an output dot to an input dot to connect, or onto a parameter to
// modulate it; click a cable to remove it.

import type { Connection, ModRoute, Patch, PatchEvent, PatchNode } from '../model/patch'
import { spec } from '../model/specs'
import { formatParam, fromNorm, toNorm, type ParamSpec } from '../model/params'
import type { AudioEngine } from '../engine/types'
import { mountSamplePicker } from './looper'
import { mountSteps, type StepGrid } from './steps'

export const SVG_NS = 'http://www.w3.org/2000/svg'
export type Point = { x: number; y: number }

function cablePath(a: Point, b: Point): string {
  const dx = Math.max(40, Math.abs(b.x - a.x) / 2)
  return `M${a.x},${a.y} C${a.x + dx},${a.y} ${b.x - dx},${b.y} ${b.x},${b.y}`
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)

interface ParamControl { spec: ParamSpec; input: HTMLInputElement | HTMLSelectElement; value: HTMLElement }

export class Patcher {
  private canvas: HTMLElement
  private svg: SVGSVGElement
  private layer: HTMLElement
  private nodeEls = new Map<string, HTMLElement>()
  private controls = new Map<string, ParamControl>() // key: `${nodeId}:${param}`
  private stepGrids = new Map<string, StepGrid>() // node id
  private cables = new Map<string, SVGPathElement>()
  private ends = new Map<string, [Point, Point]>() // cable id → its two ends
  private modCables = new Map<string, SVGPathElement>()
  private modStrips = new Map<string, HTMLElement>()

  constructor(private root: HTMLElement, private patch: Patch, private engine: AudioEngine, private toast: (msg: string) => void = console.warn) {
    root.innerHTML = `<div class="canvas"><svg class="cables"></svg><div class="nodes"></div></div>`
    this.canvas = root.querySelector('.canvas')!
    this.svg = root.querySelector('.cables')!
    this.layer = root.querySelector('.nodes')!
    patch.on((e) => this.handle(e))
  }

  /** The SVG layer the cables are drawn in, for overlays (scopes). */
  get cableLayer(): SVGSVGElement {
    return this.svg
  }

  nodeElement(id: string): HTMLElement | undefined {
    return this.nodeEls.get(id)
  }

  cableElement(id: string): SVGPathElement | undefined {
    return this.cables.get(id)
  }

  /** Where a cable starts and ends, in canvas coordinates. */
  cableEnds(id: string): [Point, Point] | undefined {
    return this.ends.get(id)
  }

  /** A sensible spot for a newly added module: the middle of what's visible. */
  visibleCenter(): Point {
    const r = this.root
    return {
      x: Math.round(r.scrollLeft + r.clientWidth / 2 - 100 + (Math.random() - 0.5) * 80),
      y: Math.round(r.scrollTop + r.clientHeight / 3 + (Math.random() - 0.5) * 80),
    }
  }

  private handle(e: PatchEvent) {
    switch (e.kind) {
      case 'nodeAdded':
        this.renderNode(e.node)
        break
      case 'nodeRemoved':
        this.nodeEls.get(e.id)?.remove()
        this.nodeEls.delete(e.id)
        this.stepGrids.delete(e.id)
        for (const k of [...this.controls.keys()]) if (k.startsWith(e.id + ':')) this.controls.delete(k)
        break
      case 'modAdded':
        this.addMod(e.mod)
        break
      case 'modRemoved':
        this.modCables.get(e.mod.id)?.remove()
        this.modCables.delete(e.mod.id)
        this.modStrips.get(e.mod.id)?.remove()
        this.modStrips.delete(e.mod.id)
        this.redrawCables(e.mod.to)
        break
      case 'modDepth': {
        const strip = this.modStrips.get(e.mod.id)
        if (strip) this.showDepth(strip, e.mod.depth)
        break
      }
      case 'nodeMoved': {
        const n = this.patch.getNode(e.id)
        const el = this.nodeEls.get(e.id)
        if (n && el) {
          el.style.left = `${n.x}px`
          el.style.top = `${n.y}px`
        }
        this.redrawCables(e.id)
        break
      }
      case 'connected':
        this.addCable(e.conn)
        break
      case 'disconnected':
        this.cables.get(e.conn.id)?.remove()
        this.cables.delete(e.conn.id)
        this.ends.delete(e.conn.id)
        break
      case 'param': {
        this.stepGrids.get(e.id)?.update(e.name, e.value)
        const c = this.controls.get(`${e.id}:${e.name}`)
        if (!c) break
        c.input.value = String(c.spec.options ? e.value : toNorm(c.spec, e.value))
        c.value.textContent = formatParam(c.spec, e.value)
        break
      }
    }
  }

  // ── nodes ──────────────────────────────────────────────────────────────

  private renderNode(node: PatchNode) {
    const s = spec(node.type)
    const el = document.createElement('div')
    el.className = 'node'
    el.dataset.cat = s.category
    el.dataset.type = s.type
    el.style.left = `${node.x}px`
    el.style.top = `${node.y}px`
    const port = (dir: 'in' | 'out', name: string, i: number) =>
      `<div class="port ${dir}" data-node="${node.id}" data-index="${i}"><span class="dot"></span><span class="pname">${esc(name)}</span></div>`
    el.innerHTML = `
      <header class="head"><span class="title">${esc(s.label)}</span><button class="remove" title="Remove module">×</button></header>
      <div class="ports">
        <div class="col">${s.inputs.map((n, i) => port('in', n, i)).join('')}</div>
        <div class="col right">${s.outputs.map((n, i) => port('out', n, i)).join('')}</div>
      </div>
      <div class="params"></div>
      <div class="extra"></div>`

    const params = el.querySelector<HTMLElement>('.params')!
    for (const p of s.params) if (!p.hidden) params.append(this.renderParam(node, p))
    if (s.ui === 'steps') this.stepGrids.set(node.id, mountSteps(params, this.patch, node))

    el.querySelector<HTMLButtonElement>('.remove')!.onclick = () => this.patch.removeNode(node.id)
    this.makeDraggable(node, el.querySelector('.head')!)
    for (const out of el.querySelectorAll<HTMLElement>('.port.out')) this.makeCableSource(node.id, out)

    this.layer.append(el)
    this.nodeEls.set(node.id, el)
    const extra = el.querySelector<HTMLElement>('.extra')!
    this.engine.mountUI(node.id, extra)
    if (node.type === 'player') mountSamplePicker(extra, this.patch, node.id, this.toast)
  }

  /** The step grid of a sequencer node, if it has one. */
  stepGrid(nodeId: string): StepGrid | undefined {
    return this.stepGrids.get(nodeId)
  }

  private renderParam(node: PatchNode, p: ParamSpec): HTMLElement {
    // The wrapper is the drop target for modulation; routes list under the row.
    const wrap = document.createElement('div')
    wrap.className = 'param-wrap'
    wrap.dataset.node = node.id
    wrap.dataset.param = p.name
    const row = wrap.appendChild(document.createElement('label'))
    row.className = 'param'
    row.innerHTML = `<span class="plabel">${esc(p.label)}</span><span class="pvalue"></span>`
    const value = row.querySelector<HTMLElement>('.pvalue')!
    const v = node.params[p.name]
    value.textContent = formatParam(p, v)

    let input: HTMLInputElement | HTMLSelectElement
    if (p.options) {
      const sel = document.createElement('select')
      p.options.forEach((o, i) => sel.add(new Option(o, String(i))))
      sel.value = String(v)
      sel.onchange = () => this.patch.setParam(node.id, p.name, Number(sel.value))
      input = sel
    } else {
      const range = document.createElement('input')
      range.type = 'range'
      range.min = '0'
      range.max = '1'
      range.step = '0.001'
      range.value = String(toNorm(p, v))
      range.oninput = () => this.patch.setParam(node.id, p.name, fromNorm(p, Number(range.value)))
      range.ondblclick = () => this.patch.setParam(node.id, p.name, p.default)
      range.title = 'Double-click to reset'
      input = range
    }
    row.append(input)
    wrap.appendChild(document.createElement('div')).className = 'mods'
    this.controls.set(`${node.id}:${p.name}`, { spec: p, input, value })
    return wrap
  }

  private makeDraggable(node: PatchNode, handle: HTMLElement) {
    handle.addEventListener('pointerdown', (ev) => {
      if ((ev.target as HTMLElement).closest('button')) return
      ev.preventDefault()
      const start = { x: ev.clientX, y: ev.clientY, nx: node.x, ny: node.y }
      handle.setPointerCapture(ev.pointerId)
      const move = (m: PointerEvent) =>
        this.patch.moveNode(node.id, Math.max(0, start.nx + m.clientX - start.x), Math.max(0, start.ny + m.clientY - start.y))
      const up = () => {
        handle.removeEventListener('pointermove', move)
        handle.removeEventListener('pointerup', up)
      }
      handle.addEventListener('pointermove', move)
      handle.addEventListener('pointerup', up)
    })
  }

  // ── cables ─────────────────────────────────────────────────────────────

  private toCanvas(clientX: number, clientY: number): Point {
    const r = this.canvas.getBoundingClientRect()
    return { x: clientX - r.left, y: clientY - r.top }
  }

  private portCenter(nodeId: string, dir: 'in' | 'out', index: number): Point | null {
    const dot = this.nodeEls.get(nodeId)?.querySelector(`.port.${dir}[data-index="${index}"] .dot`)
    if (!dot) return null
    const r = dot.getBoundingClientRect()
    return this.toCanvas(r.left + r.width / 2, r.top + r.height / 2)
  }

  private makeCableSource(nodeId: string, portEl: HTMLElement) {
    portEl.addEventListener('pointerdown', (ev) => {
      ev.preventDefault()
      ev.stopPropagation()
      const index = Number(portEl.dataset.index)
      const start = this.portCenter(nodeId, 'out', index)
      if (!start) return
      const draft = document.createElementNS(SVG_NS, 'path')
      draft.classList.add('cable', 'draft')
      this.svg.append(draft)
      this.canvas.classList.add('patching')
      const move = (m: PointerEvent) => draft.setAttribute('d', cablePath(start, this.toCanvas(m.clientX, m.clientY)))
      const up = (u: PointerEvent) => {
        window.removeEventListener('pointermove', move)
        draft.remove()
        this.canvas.classList.remove('patching')
        const hit = document.elementFromPoint(u.clientX, u.clientY)
        const port = hit?.closest<HTMLElement>('.port.in')
        const param = hit?.closest<HTMLElement>('.param-wrap')
        if (port) this.patch.connect(nodeId, index, port.dataset.node!, Number(port.dataset.index))
        else if (param) this.patch.addMod(nodeId, index, param.dataset.node!, param.dataset.param!)
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', up, { once: true })
    })
  }

  private addCable(conn: Connection) {
    const path = document.createElementNS(SVG_NS, 'path')
    path.classList.add('cable')
    path.dataset.from = conn.from
    path.dataset.out = String(conn.out)
    path.addEventListener('click', () => this.patch.disconnect(conn.id))
    path.appendChild(document.createElementNS(SVG_NS, 'title')).textContent = 'Click to disconnect'
    this.svg.append(path)
    this.cables.set(conn.id, path)
    this.drawCable(conn)
  }

  private drawCable(conn: Connection) {
    const a = this.portCenter(conn.from, 'out', conn.out)
    const b = this.portCenter(conn.to, 'in', conn.in)
    if (!a || !b) return
    this.cables.get(conn.id)?.setAttribute('d', cablePath(a, b))
    this.ends.set(conn.id, [a, b])
  }

  private redrawCables(nodeId: string) {
    for (const c of this.patch.doc.connections) if (c.from === nodeId || c.to === nodeId) this.drawCable(c)
    for (const m of this.patch.mods) if (m.from === nodeId || m.to === nodeId) this.drawMod(m)
  }

  // ── modulation routes ──────────────────────────────────────────────────

  private paramWrap(nodeId: string, param: string): HTMLElement | null {
    return this.nodeEls.get(nodeId)?.querySelector<HTMLElement>(`.param-wrap[data-param="${param}"]`) ?? null
  }

  private addMod(mod: ModRoute) {
    const wrap = this.paramWrap(mod.to, mod.param)
    const src = this.patch.getNode(mod.from)
    if (!wrap || !src) return

    const strip = document.createElement('div')
    strip.className = 'mod'
    strip.innerHTML = `<span class="mname" title="Modulation depth">~ ${esc(spec(src.type).label)}</span><span class="mdepth"></span><input type="range" min="-1" max="1" step="0.01" title="Depth: drag left to invert. Double-click for none."><button class="remove" title="Remove modulation">×</button>`
    const range = strip.querySelector<HTMLInputElement>('input')!
    range.oninput = () => this.patch.setModDepth(mod.id, Number(range.value))
    range.ondblclick = () => this.patch.setModDepth(mod.id, 0)
    strip.querySelector<HTMLButtonElement>('.remove')!.onclick = () => this.patch.removeMod(mod.id)
    this.showDepth(strip, mod.depth)
    wrap.querySelector('.mods')!.append(strip)
    this.modStrips.set(mod.id, strip)

    const path = document.createElementNS(SVG_NS, 'path')
    path.classList.add('cable', 'mod-cable')
    path.addEventListener('click', () => this.patch.removeMod(mod.id))
    path.appendChild(document.createElementNS(SVG_NS, 'title')).textContent = 'Click to remove this modulation'
    this.svg.append(path)
    this.modCables.set(mod.id, path)
    // The strip made the target taller, which moves its other routes' ends too.
    this.redrawCables(mod.to)
  }

  private showDepth(strip: HTMLElement, depth: number) {
    strip.querySelector<HTMLInputElement>('input')!.value = String(depth)
    strip.querySelector<HTMLElement>('.mdepth')!.textContent = `${depth > 0 ? '+' : ''}${Math.round(depth * 100)}%`
  }

  private drawMod(mod: ModRoute) {
    const a = this.portCenter(mod.from, 'out', mod.out)
    const row = this.paramWrap(mod.to, mod.param)?.querySelector('.param')
    if (!a || !row) return
    const r = row.getBoundingClientRect()
    const b = this.toCanvas(r.left - 9, r.top + 8)
    this.modCables.get(mod.id)?.setAttribute('d', cablePath(a, b))
  }
}
