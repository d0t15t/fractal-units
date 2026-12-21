// Live granulator. Records its input into a circular buffer and plays
// overlapping, Hann-windowed grains read from behind the write head.
// Runs on the audio thread: no allocation inside process().

const BUFFER_SECONDS = 12
const MAX_GRAINS = 96

interface Grain { active: boolean; pos: number; rate: number; age: number; len: number; gl: number; gr: number }

class GranulatorProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    const k = 'k-rate' as const
    return [
      { name: 'size', defaultValue: 80, minValue: 5, maxValue: 1000, automationRate: k }, // ms
      { name: 'density', defaultValue: 20, minValue: 0.5, maxValue: 200, automationRate: k }, // grains/s
      { name: 'position', defaultValue: 0.1, minValue: 0.01, maxValue: 4, automationRate: k }, // s behind live
      { name: 'spread', defaultValue: 0.3, minValue: 0, maxValue: 4, automationRate: k }, // s of random offset
      { name: 'pitch', defaultValue: 0, minValue: -24, maxValue: 24, automationRate: k }, // semitones
      { name: 'jitter', defaultValue: 0, minValue: 0, maxValue: 12, automationRate: k }, // semitones of randomness
      { name: 'width', defaultValue: 0.8, minValue: 0, maxValue: 1, automationRate: k },
      { name: 'freeze', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: k },
      { name: 'mix', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: k },
    ]
  }

  private buf = new Float32Array(Math.ceil(sampleRate * BUFFER_SECONDS))
  private write = 0
  private countdown = 0
  private alive = true
  private grains: Grain[] = Array.from({ length: MAX_GRAINS }, () => ({ active: false, pos: 0, rate: 1, age: 0, len: 1, gl: 0, gr: 0 }))

  constructor() {
    super()
    this.port.onmessage = (e) => {
      if (e.data === 'dispose') this.alive = false
    }
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][], params: Record<string, Float32Array>): boolean {
    if (!this.alive) return false
    const input = inputs[0]
    const L = outputs[0][0]
    const R = outputs[0][1] ?? L
    const buf = this.buf
    const blen = buf.length

    const sizeS = params.size[0] / 1000
    const density = params.density[0]
    const frozen = params.freeze[0] >= 0.5
    const mix = params.mix[0]
    const dryG = Math.cos((mix * Math.PI) / 2)
    const wetG = Math.sin((mix * Math.PI) / 2)
    // Keep loudness roughly constant as grains overlap more.
    const comp = 1 / Math.sqrt(Math.max(1, density * sizeS))
    const chans = input.length

    for (let i = 0; i < L.length; i++) {
      let x = 0
      for (let c = 0; c < chans; c++) x += input[c][i]
      if (chans > 1) x /= chans

      if (!frozen) {
        buf[this.write] = x
        if (++this.write >= blen) this.write = 0
      }

      if (--this.countdown <= 0) {
        this.spawn(sizeS, params.position[0], params.spread[0], params.pitch[0], params.jitter[0], params.width[0])
        this.countdown = (sampleRate / density) * (0.5 + Math.random())
      }

      let l = 0
      let r = 0
      for (const g of this.grains) {
        if (!g.active) continue
        const env = 0.5 - 0.5 * Math.cos((2 * Math.PI * g.age) / g.len)
        const i0 = Math.floor(g.pos)
        const i1 = i0 + 1 >= blen ? 0 : i0 + 1
        const s = (buf[i0] + (buf[i1] - buf[i0]) * (g.pos - i0)) * env
        l += s * g.gl
        r += s * g.gr
        g.pos += g.rate
        if (g.pos >= blen) g.pos -= blen
        if (++g.age >= g.len) g.active = false
      }

      L[i] = x * dryG + l * comp * wetG
      if (R !== L) R[i] = x * dryG + r * comp * wetG
    }
    return true
  }

  private spawn(sizeS: number, position: number, spread: number, pitch: number, jitter: number, width: number) {
    const g = this.grains.find((g) => !g.active)
    if (!g) return
    const blen = this.buf.length
    const rate = Math.pow(2, (pitch + (Math.random() * 2 - 1) * jitter) / 12)
    const len = Math.max(16, Math.floor(sizeS * sampleRate))
    // A grain reading faster than real time must start further back so it never overtakes the write head.
    const lead = rate > 1 ? (rate - 1) * len : 0
    const back = (position + Math.random() * spread) * sampleRate + lead
    const pan = 0.5 + (Math.random() - 0.5) * width
    g.active = true
    g.pos = (((this.write - back) % blen) + blen) % blen
    g.rate = rate
    g.age = 0
    g.len = len
    g.gl = Math.cos((pan * Math.PI) / 2)
    g.gr = Math.sin((pan * Math.PI) / 2)
  }
}

registerProcessor('granulator-processor', GranulatorProcessor)
