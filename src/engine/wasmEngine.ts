// The Rust engine (compiled to WebAssembly) running inside a single
// AudioWorklet. This side only translates patch events into host messages
// and handles what must stay in the browser: the microphone and file decoding.

import type { Patch, PatchEvent } from '../model/patch'
import { SPECS, spec } from '../model/specs'
import type { AudioEngine } from './types'
import { CMD_PLAY, type EngineExports, type HostMessage, type HostReply, type ModuleDescription } from './protocol'
import { Telemetry } from './telemetry'
import { loadSample } from './samples'
import hostUrl from './worklets/wasm-host.ts?worker&url'
import wasmUrl from './wasm/fractal_units_engine.wasm?url'

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = '') {
  const e = document.createElement(tag)
  e.className = cls
  e.textContent = text
  return e
}

export class WasmEngine implements AudioEngine {
  readonly name = 'rust'
  private ctx: AudioContext | null = null
  private node: AudioWorkletNode | null = null
  private handles = new Map<string, number>()
  private ids = new Map<number, string>() // handle → node id
  readonly telemetry = new Telemetry()
  private types = new Map<string, string>() // node id → module type
  private nextHandle = 1
  private typeIndex = new Map<string, number>()

  private micUsers = new Set<string>()
  private mic: { stream: MediaStream; src: MediaStreamAudioSourceNode } | null = null
  private micStatus = 'asking for microphone…'
  private micLabels = new Map<string, HTMLElement>()

  /** Loopers with audio, Loopers playing, and their buttons' refresh functions. */
  private loaded = new Set<string>()
  private playing = new Set<string>()
  private playerButtons = new Map<string, () => void>()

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
    return this.node
  }

  async start() {
    if (this.ctx) return
    const bytes = await (await fetch(wasmUrl)).arrayBuffer()
    await this.checkRegistry(bytes)
    const ctx = new AudioContext({ latencyHint: 'interactive' })
    await ctx.audioWorklet.addModule(hostUrl)
    const node = new AudioWorkletNode(ctx, 'engine-host', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      processorOptions: { wasm: bytes },
    })
    node.port.onmessage = (ev: MessageEvent<HostReply>) => {
      const m = ev.data
      if ('telemetry' in m) this.telemetry.update(m.telemetry, (h) => this.ids.get(h))
      else if (m.error) console.error('[engine]', m.error)
    }
    node.connect(ctx.destination)
    this.ctx = ctx
    this.node = node
    for (const n of this.patch.doc.nodes) this.handle({ kind: 'nodeAdded', node: n })
    for (const c of this.patch.doc.connections) this.handle({ kind: 'connected', conn: c })
    for (const m of this.patch.mods) this.handle({ kind: 'modAdded', mod: m })
    await ctx.resume()
  }

  async toggle() {
    if (!this.ctx) return
    if (this.running) await this.ctx.suspend()
    else await this.ctx.resume()
  }

  /** Read the engine's module list and make sure it agrees with src/model/specs.ts. */
  private async checkRegistry(bytes: ArrayBuffer) {
    const { instance } = await WebAssembly.instantiate(bytes, {})
    const x = instance.exports as unknown as EngineExports
    // Call first, then read memory: building the string can grow (and so detach) memory.buffer.
    const ptr = x.engine_describe_ptr()
    const len = x.engine_describe_len()
    const json = new TextDecoder().decode(new Uint8Array(x.memory.buffer, ptr, len))
    const described: ModuleDescription[] = JSON.parse(json)
    described.forEach((d, i) => this.typeIndex.set(d.type, i))
    const problems: string[] = []
    for (const s of SPECS) {
      const d = described.find((d) => d.type === s.type)
      if (!d) {
        problems.push(`${s.type}: missing from the engine`)
        continue
      }
      if (d.inputs !== s.inputs.length || d.outputs !== s.outputs.length) problems.push(`${s.type}: port counts differ`)
      const names = s.params.map((p) => p.name).join(',')
      if (d.params.join(',') !== names) problems.push(`${s.type}: params are [${d.params}] in the engine, [${names}] in specs.ts`)
    }
    if (problems.length) throw new Error(`Engine and specs.ts disagree:\n${problems.join('\n')}`)
  }

  private send(m: HostMessage, transfer: Transferable[] = []) {
    this.node?.port.postMessage(m, transfer)
  }

  private handle(e: PatchEvent) {
    if (!this.node) return
    switch (e.kind) {
      case 'nodeAdded': {
        const h = this.nextHandle++
        const t = this.typeIndex.get(e.node.type)
        if (t === undefined) return console.warn(`No engine implementation for ${e.node.type}`)
        this.handles.set(e.node.id, h)
        this.ids.set(h, e.node.id)
        this.types.set(e.node.id, e.node.type)
        this.send({ op: 'add', h, t })
        spec(e.node.type).params.forEach((p, i) => this.send({ op: 'param', h, p: i, v: e.node.params[p.name], imm: true }))
        if (e.node.type === 'input') this.useMic(e.node.id)
        if (e.node.type === 'player' && e.node.sample) this.loadSample(e.node.id)
        break
      }
      case 'sample':
        this.loadSample(e.id)
        break
      case 'nodeRemoved': {
        const h = this.handles.get(e.id)
        if (h !== undefined) {
          this.send({ op: 'remove', h })
          this.ids.delete(h)
        }
        this.handles.delete(e.id)
        this.types.delete(e.id)
        this.releaseMic(e.id)
        this.loaded.delete(e.id)
        this.playing.delete(e.id)
        this.playerButtons.delete(e.id)
        break
      }
      case 'connected':
      case 'disconnected': {
        const a = this.handles.get(e.conn.from)
        const b = this.handles.get(e.conn.to)
        if (a === undefined || b === undefined) return
        this.send({ op: e.kind === 'connected' ? 'connect' : 'disconnect', a, o: e.conn.out, b, i: e.conn.in })
        break
      }
      case 'modAdded':
      case 'modDepth':
      case 'modRemoved': {
        const a = this.handles.get(e.mod.from)
        const b = this.handles.get(e.mod.to)
        const type = this.types.get(e.mod.to)
        if (a === undefined || b === undefined || !type) return
        const params = spec(type).params
        const p = params.findIndex((p) => p.name === e.mod.param)
        if (p < 0) return
        if (e.kind === 'modRemoved') return this.send({ op: 'unmod', a, o: e.mod.out, b, p })
        const ps = params[p]
        this.send({
          op: 'mod', a, o: e.mod.out, b, p, d: e.mod.depth,
          min: ps.min, max: ps.max, exp: ps.curve === 'exp', steps: ps.options?.length ?? 0,
        })
        break
      }
      case 'param': {
        const h = this.handles.get(e.id)
        const type = this.types.get(e.id)
        if (h === undefined || !type) return
        const p = spec(type).params.findIndex((p) => p.name === e.name)
        if (p >= 0) this.send({ op: 'param', h, p, v: e.value, imm: false })
        break
      }
    }
  }

  // ── microphone: one shared stream feeds the engine's host input ───────

  private setMicStatus(s: string) {
    this.micStatus = s
    for (const l of this.micLabels.values()) l.textContent = s
  }

  private async useMic(id: string) {
    this.micUsers.add(id)
    if (this.mic || !this.ctx || !this.node) return
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } })
      if (!this.micUsers.size) return stream.getTracks().forEach((t) => t.stop())
      const src = this.ctx.createMediaStreamSource(stream)
      src.connect(this.node)
      this.mic = { stream, src }
      this.setMicStatus(stream.getAudioTracks()[0]?.label || 'listening')
    } catch (err) {
      this.setMicStatus(`no input: ${(err as Error).message}`)
    }
  }

  private releaseMic(id: string) {
    this.micUsers.delete(id)
    this.micLabels.delete(id)
    if (this.micUsers.size || !this.mic) return
    this.mic.src.disconnect()
    this.mic.stream.getTracks().forEach((t) => t.stop())
    this.mic = null
    this.micStatus = 'asking for microphone…'
  }

  // ── per-module controls ────────────────────────────────────────────────

  mountUI(id: string, host: HTMLElement) {
    const type = this.types.get(id)
    if (type === 'input') this.micLabels.set(id, host.appendChild(el('div', 'status', this.micStatus)))
    if (type === 'player') this.mountPlayer(id, host)
  }

  private mountPlayer(id: string, host: HTMLElement) {
    const btn = el('button', 'small', 'play')
    const refresh = () => {
      btn.textContent = this.playing.has(id) ? 'stop' : 'play'
      btn.disabled = !this.loaded.has(id)
    }
    this.playerButtons.set(id, refresh)
    btn.onclick = () => {
      const h = this.handles.get(id)
      if (h === undefined) return
      const playing = !this.playing.has(id)
      if (playing) this.playing.add(id)
      else this.playing.delete(id)
      this.send({ op: 'cmd', h, c: CMD_PLAY, v: playing ? 1 : 0 })
      refresh()
    }
    host.append(btn)
    refresh()
  }

  /** Decode a Looper's audio and hand it to the engine, which starts playing it. */
  private loadSample(id: string) {
    const node = this.patch.getNode(id)
    if (!this.ctx || !node) return
    loadSample(this.ctx, id, node.sample, (buf) => {
      const h = this.handles.get(id)
      if (h === undefined) return
      const l = buf ? buf.getChannelData(0).slice() : new Float32Array(0)
      const r = buf ? (buf.numberOfChannels > 1 ? buf.getChannelData(1) : buf.getChannelData(0)).slice() : new Float32Array(0)
      this.send({ op: 'buffer', h, l, r }, [l.buffer, r.buffer])
      if (buf) {
        this.loaded.add(id)
        this.playing.add(id)
      } else {
        this.loaded.delete(id)
        this.playing.delete(id)
      }
      this.playerButtons.get(id)?.()
    })
  }

}
