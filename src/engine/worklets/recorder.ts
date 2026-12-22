// Taps whatever is connected to its input and, while recording, sends the
// audio to the main thread in chunks. Outputs silence (it's connected to the
// destination only so the browser keeps processing it).

const CHUNK = 16384 // frames per message: about a third of a second

class RecorderTap extends AudioWorkletProcessor {
  private recording = false
  private l = new Float32Array(CHUNK)
  private r = new Float32Array(CHUNK)
  private n = 0

  constructor() {
    super()
    this.port.onmessage = (ev: MessageEvent<'start' | 'stop'>) => {
      if (ev.data === 'start') {
        this.n = 0
        this.recording = true
      } else {
        this.recording = false
        this.flush()
        this.port.postMessage({ done: true })
      }
    }
  }

  private flush() {
    if (!this.n) return
    const l = this.l.slice(0, this.n)
    const r = this.r.slice(0, this.n)
    this.port.postMessage({ l, r }, [l.buffer, r.buffer])
    this.n = 0
  }

  process(inputs: Float32Array[][]): boolean {
    if (!this.recording) return true
    const [left, right = left] = inputs[0]
    const frames = left?.length ?? 128
    for (let i = 0; i < frames; i++) {
      this.l[this.n] = left ? left[i] : 0
      this.r[this.n] = right ? right[i] : 0
      if (++this.n === CHUNK) this.flush()
    }
    return true
  }
}

registerProcessor('recorder-tap', RecorderTap)
