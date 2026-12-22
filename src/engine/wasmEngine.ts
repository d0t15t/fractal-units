// The Rust engine compiled to WebAssembly, running inside a single
// AudioWorklet (worklets/wasm-host.ts). The microphone comes in through the
// worklet node's input.

import { RustEngine } from './rustEngine'
import type { EngineExports, HostMessage, HostReply } from './protocol'
import { Recorder } from './recorder'
import hostUrl from './worklets/wasm-host.ts?worker&url'
import wasmUrl from './wasm/fractal_units_engine.wasm?url'

export class WasmEngine extends RustEngine {
  readonly name = 'rust'
  private ctx: AudioContext | null = null
  private node: AudioWorkletNode | null = null
  private mic: { stream: MediaStream; src: MediaStreamAudioSourceNode } | null = null

  get running() {
    return this.ctx?.state === 'running'
  }

  get context() {
    return this.ctx
  }

  get output() {
    return this.node
  }

  protected async open() {
    const bytes = await (await fetch(wasmUrl)).arrayBuffer()
    const described = await describe(bytes)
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
      if ('telemetry' in m) this.report(m.telemetry)
      else if (m.error) console.error('[engine]', m.error)
    }
    node.connect(ctx.destination)
    this.ctx = ctx
    this.node = node
    void ctx.resume()
    return described
  }

  async toggle() {
    if (!this.ctx) return
    if (this.running) await this.ctx.suspend()
    else await this.ctx.resume()
  }

  recorder() {
    return this.ctx && this.node ? new Recorder(this.ctx, this.node) : null
  }

  protected post(m: HostMessage) {
    this.node?.port.postMessage(m)
  }

  protected postBuffer(h: number, l: Float32Array, r: Float32Array) {
    this.node?.port.postMessage({ op: 'buffer', h, l, r } satisfies HostMessage, [l.buffer, r.buffer])
  }

  protected decoder() {
    return this.ctx
  }

  protected async inputOn() {
    if (!this.ctx || !this.node) throw new Error('audio is off')
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } })
    const src = this.ctx.createMediaStreamSource(stream)
    src.connect(this.node)
    this.mic = { stream, src }
    return stream.getAudioTracks()[0]?.label || 'listening'
  }

  protected inputOff() {
    if (!this.mic) return
    this.mic.src.disconnect()
    this.mic.stream.getTracks().forEach((t) => t.stop())
    this.mic = null
  }
}

/** The engine's module list, read from its exports. */
async function describe(bytes: ArrayBuffer): Promise<string> {
  const { instance } = await WebAssembly.instantiate(bytes, {})
  const x = instance.exports as unknown as EngineExports
  // Call first, then read memory: building the string can grow (and so detach) memory.buffer.
  const ptr = x.engine_describe_ptr()
  const len = x.engine_describe_len()
  return new TextDecoder().decode(new Uint8Array(x.memory.buffer, ptr, len))
}
