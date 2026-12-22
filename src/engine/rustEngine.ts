// The Rust engine as the UI sees it, wherever it runs: in an AudioWorklet as
// WebAssembly (WasmEngine) or natively in the Mac app (NativeEngine). This
// part translates patch events into host messages, checks the engine's module
// list against specs.ts, and handles Looper audio and the input's status; the
// subclasses only move messages and audio.

import type { Patch, PatchEvent } from '../model/patch'
import { SPECS, spec } from '../model/specs'
import type { AudioEngine, Recording } from './types'
import { CMD_PLAY, type HostMessage, type ModuleDescription } from './protocol'
import { Telemetry } from './telemetry'
import { loadSample } from './samples'

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = '') {
  const e = document.createElement(tag)
  e.className = cls
  e.textContent = text
  return e
}

export abstract class RustEngine implements AudioEngine {
  abstract readonly name: string
  abstract readonly running: boolean
  abstract readonly context: AudioContext | null
  abstract readonly output: AudioNode | null
  abstract toggle(): Promise<void>
  abstract recorder(): Recording | null

  /** Start the audio and return the engine's module list (JSON from engine_describe). */
  protected abstract open(): Promise<string>
  protected abstract post(m: HostMessage): void
  /** A Looper's audio (empty arrays clear it). */
  protected abstract postBuffer(h: number, l: Float32Array, r: Float32Array): void
  /** Turn the audio input on; returns a label for the Live Input module. */
  protected abstract inputOn(): Promise<string>
  protected abstract inputOff(): void
  /** A context to decode audio files with, at the engine's rate. */
  protected abstract decoder(): BaseAudioContext | null

  protected started = false
  private handles = new Map<string, number>()
  private ids = new Map<number, string>() // handle → node id
  readonly telemetry = new Telemetry()
  private types = new Map<string, string>() // node id → module type
  private nextHandle = 1
  private typeIndex = new Map<string, number>()

  private micUsers = new Set<string>()
  private micOn = false
  private micStatus = 'asking for microphone…'
  private micLabels = new Map<string, HTMLElement>()

  /** Loopers with audio, Loopers playing, and their buttons' refresh functions. */
  private loaded = new Set<string>()
  private playing = new Set<string>()
  private playerButtons = new Map<string, () => void>()

  constructor(private patch: Patch) {
    patch.on((e) => this.handle(e))
  }

  async start() {
    if (this.started) return
    this.checkRegistry(await this.open())
    this.started = true
    this.replay()
  }

  /** Send the whole patch to a fresh engine (after starting, or switching devices). */
  protected replay() {
    this.handles.clear()
    this.ids.clear()
    this.types.clear()
    this.loaded.clear()
    this.playing.clear()
    this.telemetry.clear()
    for (const n of this.patch.doc.nodes) this.handle({ kind: 'nodeAdded', node: n })
    for (const c of this.patch.doc.connections) this.handle({ kind: 'connected', conn: c })
    for (const m of this.patch.mods) this.handle({ kind: 'modAdded', mod: m })
    for (const refresh of this.playerButtons.values()) refresh()
  }

  /** Decode a telemetry report from the engine. */
  protected report(data: Float32Array) {
    this.telemetry.update(data, (h) => this.ids.get(h))
  }

  /** Read the engine's module list and make sure it agrees with src/model/specs.ts. */
  private checkRegistry(json: string) {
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

  private send(m: HostMessage) {
    this.post(m)
  }

  private handle(e: PatchEvent) {
    if (!this.started) return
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
    if (this.micOn || !this.started) return
    this.micOn = true
    try {
      const label = await this.inputOn()
      if (!this.micUsers.size) return this.stopInput()
      this.setMicStatus(label)
    } catch (err) {
      this.micOn = false
      this.setMicStatus(`no input: ${(err as Error).message}`)
    }
  }

  private releaseMic(id: string) {
    this.micUsers.delete(id)
    this.micLabels.delete(id)
    if (this.micUsers.size || !this.micOn) return
    this.stopInput()
  }

  private stopInput() {
    this.micOn = false
    this.inputOff()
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
    const ctx = this.decoder()
    if (!ctx || !node) return
    loadSample(ctx, id, node.sample, (buf) => {
      const h = this.handles.get(id)
      if (h === undefined) return
      const l = buf ? buf.getChannelData(0).slice() : new Float32Array(0)
      const r = buf ? (buf.numberOfChannels > 1 ? buf.getChannelData(1) : buf.getChannelData(0)).slice() : new Float32Array(0)
      this.postBuffer(h, l, r)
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
