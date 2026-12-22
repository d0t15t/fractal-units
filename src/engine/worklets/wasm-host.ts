// Runs the Rust engine on the audio thread. Each render quantum it copies the
// node's input into wasm memory, calls engine_process, and copies the result out.
// Commands from the main thread are applied between quanta (onmessage runs on
// this same thread), so no locking is needed.

import type { EngineExports, HostMessage, HostReply } from '../protocol'

const BLOCK = 128
/** Telemetry reports per second (levels and scopes for the UI). */
const REPORTS_PER_SECOND = 30

class EngineHost extends AudioWorkletProcessor {
  private x: EngineExports
  private e: number
  private mem: ArrayBuffer | null = null
  private inView = new Float32Array(0)
  private outView = new Float32Array(0)
  private reportEvery = Math.max(1, Math.round(sampleRate / BLOCK / REPORTS_PER_SECOND))
  private untilReport = 0

  constructor(options?: { processorOptions?: { wasm: ArrayBuffer } }) {
    super()
    const module = new WebAssembly.Module(options!.processorOptions!.wasm)
    this.x = new WebAssembly.Instance(module, {}).exports as unknown as EngineExports
    this.e = this.x.engine_new(sampleRate)
    this.port.onmessage = (ev: MessageEvent<HostMessage>) => this.apply(ev.data)
  }

  /** Views into wasm memory go stale whenever it grows; rebuild them when that happens. */
  private views() {
    const buf = this.x.memory.buffer
    if (this.mem === buf) return
    this.mem = buf
    this.inView = new Float32Array(buf, this.x.engine_input_ptr(this.e), BLOCK * 2)
    this.outView = new Float32Array(buf, this.x.engine_output_ptr(this.e), BLOCK * 2)
  }

  private apply(m: HostMessage) {
    const { x, e } = this
    switch (m.op) {
      case 'add':
        if (!x.engine_add_node(e, m.h, m.t)) this.post({ error: `engine rejected module type ${m.t}` })
        break
      case 'remove':
        x.engine_remove_node(e, m.h)
        x.engine_collect_garbage(e) // here, between render calls, never inside one
        break
      case 'connect':
        x.engine_connect(e, m.a, m.o, m.b, m.i)
        break
      case 'disconnect':
        x.engine_disconnect(e, m.a, m.o, m.b, m.i)
        break
      case 'param':
        x.engine_set_param(e, m.h, m.p, m.v, m.imm ? 1 : 0)
        break
      case 'cmd':
        x.engine_command(e, m.h, m.c, m.v)
        break
      case 'mod':
        x.engine_set_mod(e, m.a, m.o, m.b, m.p, m.d, m.min, m.max, m.exp ? 1 : 0, m.steps)
        break
      case 'unmod':
        x.engine_remove_mod(e, m.a, m.o, m.b, m.p)
        break
      case 'buffer': {
        const frames = m.l.length
        const ptr = x.engine_buffer_alloc(e, m.h, frames)
        if (!ptr && frames) break // (an empty buffer clears the Looper)
        const dst = new Float32Array(x.memory.buffer, ptr, frames * 2)
        dst.set(m.l, 0)
        dst.set(m.r, frames)
        x.engine_buffer_commit(e, m.h)
        break
      }
    }
  }

  private report() {
    // Call first, then read memory (building the report may move it).
    const len = this.x.engine_telemetry(this.e)
    const ptr = this.x.engine_telemetry_ptr(this.e)
    const telemetry = new Float32Array(this.x.memory.buffer, ptr, len).slice()
    this.post({ telemetry }, [telemetry.buffer])
  }

  private post(m: HostReply, transfer: Transferable[] = []) {
    this.port.postMessage(m, transfer)
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0]
    const frames = Math.min(BLOCK, out[0].length)
    this.views()
    const [l, r = l] = inputs[0]
    if (l) {
      this.inView.set(l.subarray(0, frames), 0)
      this.inView.set(r.subarray(0, frames), BLOCK)
    } else {
      this.inView.fill(0)
    }
    this.x.engine_process(this.e, frames)
    this.views() // processing can allocate (e.g. after a topology change)
    out[0].set(this.outView.subarray(0, frames))
    out[1]?.set(this.outView.subarray(BLOCK, BLOCK + frames))
    if (--this.untilReport <= 0) {
      this.untilReport = this.reportEvery
      this.report()
    }
    return true
  }
}

registerProcessor('engine-host', EngineHost)
