// The Rust engine running natively in the Mac app, on CoreAudio
// (src-tauri/src/audio.rs). Messages go over Tauri's IPC in batches, in
// order; telemetry is polled; Looper audio is decoded here and sent as raw
// samples; the audio input is opened natively.

import { invoke } from '@tauri-apps/api/core'
import { RustEngine } from './rustEngine'
import type { HostMessage } from './protocol'
import type { Recording } from './types'

/** What `audio_start` / `audio_input` report. */
export interface NativeStatus {
  sampleRate: number
  device: string
  input: string | null
  inputError: string | null
  channels: number
  dropouts: number
}

const TELEMETRY_MS = 33

export class NativeEngine extends RustEngine {
  readonly name = 'native'
  private on = false
  private status: NativeStatus | null = null
  private queue: HostMessage[] = []
  /** Every IPC call joins this chain, so the engine sees them in the order they were made. */
  private chain: Promise<unknown> = Promise.resolve()
  private timer = 0
  private offline: OfflineAudioContext | null = null
  private device: string | null = null
  /** Told when the device or its status changes (the toolbar's device menu). */
  onStatus: (s: NativeStatus) => void = () => {}

  get running() {
    return this.on
  }

  // The output isn't an AudioNode here: recording goes through `recorder()`.
  readonly context = null
  readonly output = null

  get sampleRate() {
    return this.status?.sampleRate ?? 48_000
  }

  protected async open() {
    const described = await invoke<string>('engine_describe')
    await this.openDevice(this.device)
    return described
  }

  private async openDevice(device: string | null) {
    this.status = await invoke<NativeStatus>('audio_start', { device, input: false })
    this.device = this.status.device
    this.offline = new OfflineAudioContext(2, 1, this.status.sampleRate)
    this.on = true
    this.startTelemetry()
    this.onStatus(this.status)
  }

  /** Output devices, the system default first. */
  devices() {
    return invoke<string[]>('audio_devices')
  }

  get currentDevice() {
    return this.device
  }

  /** Move to another output device: a new engine at its rate, with the whole patch sent again. */
  async setDevice(name: string) {
    await this.flush()
    await this.openDevice(name)
    this.replay()
  }

  async toggle() {
    // Off sends silence by stopping the streams; on reopens the same device and engine state.
    if (this.on) {
      this.on = false
      clearInterval(this.timer)
      await invoke('audio_pause', { paused: true })
    } else {
      await invoke('audio_pause', { paused: false })
      this.on = true
      this.startTelemetry()
    }
  }

  private startTelemetry() {
    clearInterval(this.timer)
    let busy = false
    this.timer = window.setInterval(async () => {
      if (busy) return
      busy = true
      try {
        const buf = await invoke<ArrayBuffer>('engine_telemetry')
        this.report(new Float32Array(buf))
      } finally {
        busy = false
      }
    }, TELEMETRY_MS)
  }

  protected post(m: HostMessage) {
    if (m.op === 'buffer') return this.postBuffer(m.h, m.l, m.r)
    if (!this.queue.length) queueMicrotask(() => void this.flush())
    this.queue.push(m)
  }

  /** Send the queued messages as one batch. */
  private flush() {
    if (!this.queue.length) return this.chain
    const msgs = this.queue
    this.queue = []
    this.chain = this.chain
      .then(() => invoke<string[]>('engine_send', { msgs }))
      .then((problems) => problems.forEach((p) => console.error('[engine]', p)))
      .catch((err) => console.error('[engine]', err))
    return this.chain
  }

  protected postBuffer(h: number, l: Float32Array, r: Float32Array) {
    void this.flush() // the module must exist before its audio arrives
    const both = new Float32Array(l.length * 2)
    both.set(l, 0)
    both.set(r, l.length)
    const bytes = new Uint8Array(both.buffer)
    this.chain = this.chain
      .then(() => invoke('engine_buffer', bytes, { headers: { 'x-handle': String(h) } }))
      .catch((err) => console.error('[engine]', err))
  }

  protected decoder() {
    return this.offline
  }

  protected async inputOn() {
    await this.flush()
    const s = await invoke<NativeStatus>('audio_input', { on: true })
    this.status = s
    if (!s.input) throw new Error(s.inputError ?? 'no input device')
    return s.input
  }

  protected inputOff() {
    void invoke<NativeStatus>('audio_input', { on: false }).then((s) => (this.status = s))
  }

  recorder(): Recording | null {
    return this.on ? new NativeRecording(this.sampleRate) : null
  }
}

class NativeRecording implements Recording {
  recording = false
  private began = 0
  private ended = 0

  constructor(private rate: number) {}

  get seconds() {
    return ((this.recording ? performance.now() : this.ended) - this.began) / 1000
  }

  get bytes() {
    return this.seconds * this.rate * 8
  }

  async start() {
    await invoke('record_start')
    this.began = performance.now()
    this.recording = true
  }

  async stop() {
    const wav = await invoke<ArrayBuffer>('record_stop')
    this.ended = performance.now()
    this.recording = false
    return new Blob([wav], { type: 'audio/wav' })
  }
}
