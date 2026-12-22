// Mirrors the patch document as a live Web Audio graph. It never changes the
// patch, only follows its events, so it can be replaced wholesale later.

import type { Connection, Patch, PatchEvent, PatchNode } from '../model/patch'
import { FACTORIES, type ModuleInstance } from './factories'
import type { AudioEngine } from './types'
import granulatorUrl from './worklets/granulator.ts?worker&url'

export class WebAudioEngine implements AudioEngine {
  readonly name = 'web audio'
  readonly telemetry = null
  ctx: AudioContext | null = null
  private master: GainNode | null = null
  private instances = new Map<string, ModuleInstance>()

  constructor(private patch: Patch) {
    patch.on((e) => this.handle(e))
  }

  get running() {
    return this.ctx?.state === 'running'
  }

  get context() {
    return this.ctx
  }

  get output() {
    return this.master
  }

  /** Must be called from a user gesture (browsers block audio until then). */
  async start() {
    if (this.ctx) return
    const ctx = new AudioContext({ latencyHint: 'interactive' })
    await ctx.audioWorklet.addModule(granulatorUrl)
    this.master = ctx.createGain()
    this.master.connect(ctx.destination)
    this.ctx = ctx
    for (const n of this.patch.doc.nodes) this.add(n)
    for (const c of this.patch.doc.connections) this.connect(c)
    await ctx.resume()
  }

  async toggle() {
    if (!this.ctx) return
    if (this.running) await this.ctx.suspend()
    else await this.ctx.resume()
  }

  mountUI(id: string, el: HTMLElement) {
    this.instances.get(id)?.mountUI?.(el)
  }

  private handle(e: PatchEvent) {
    if (!this.ctx) return
    switch (e.kind) {
      case 'nodeAdded':
        this.add(e.node)
        break
      case 'nodeRemoved':
        this.instances.get(e.id)?.dispose()
        this.instances.delete(e.id)
        break
      case 'connected':
        this.connect(e.conn)
        break
      case 'disconnected':
        this.disconnect(e.conn)
        break
      case 'param':
        this.instances.get(e.id)?.setParam(e.name, e.value, false)
        break
    }
  }

  private add(n: PatchNode) {
    const factory = FACTORIES[n.type]
    if (!factory || !this.ctx || !this.master) return console.warn(`No engine implementation for ${n.type}`)
    const inst = factory(this.ctx, this.master)
    for (const [name, v] of Object.entries(n.params)) inst.setParam(name, v, true)
    this.instances.set(n.id, inst)
  }

  private ends(c: Connection) {
    return [this.instances.get(c.from)?.outputs[c.out], this.instances.get(c.to)?.inputs[c.in]] as const
  }

  private connect(c: Connection) {
    const [src, dst] = this.ends(c)
    if (src && dst) src.connect(dst)
  }

  private disconnect(c: Connection) {
    const [src, dst] = this.ends(c)
    if (!src || !dst) return
    try {
      src.disconnect(dst)
    } catch {
      /* already gone */
    }
  }
}
