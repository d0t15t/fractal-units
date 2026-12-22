// Records an engine's output to memory and returns it as a WAV file.

import { encodeWav } from './wav'
import type { Recording } from './types'
import recorderUrl from './worklets/recorder.ts?worker&url'

const loaded = new WeakSet<AudioContext>()

export class Recorder implements Recording {
  private tap: AudioWorkletNode | null = null
  private chunks: { l: Float32Array; r: Float32Array }[] = []
  private done: (() => void) | null = null
  frames = 0
  recording = false

  constructor(private ctx: AudioContext, private source: AudioNode) {}

  get seconds() {
    return this.frames / this.ctx.sampleRate
  }

  /** Approximate size of the WAV so far. */
  get bytes() {
    return this.frames * 8
  }

  async start() {
    if (this.recording) return
    if (!loaded.has(this.ctx)) {
      await this.ctx.audioWorklet.addModule(recorderUrl)
      loaded.add(this.ctx)
    }
    if (!this.tap) {
      this.tap = new AudioWorkletNode(this.ctx, 'recorder-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] })
      this.tap.port.onmessage = (ev) => {
        if (ev.data.done) return this.done?.()
        this.chunks.push(ev.data)
        this.frames += ev.data.l.length
      }
      this.source.connect(this.tap)
      this.tap.connect(this.ctx.destination) // silent; keeps it processing
    }
    this.chunks = []
    this.frames = 0
    this.recording = true
    this.tap.port.postMessage('start')
  }

  /** Stop and return what was recorded. */
  async stop(): Promise<Blob> {
    if (!this.recording || !this.tap) throw new Error('not recording')
    this.recording = false
    await new Promise<void>((resolve) => {
      this.done = resolve
      this.tap!.port.postMessage('stop')
    })
    const join = (key: 'l' | 'r') => {
      const out = new Float32Array(this.frames)
      let o = 0
      for (const c of this.chunks) {
        out.set(c[key], o)
        o += c[key].length
      }
      return out
    }
    const blob = encodeWav(join('l'), join('r'), this.ctx.sampleRate)
    this.chunks = []
    return blob
  }
}
