// Web Audio implementations of the modules described in src/model/specs.ts.
// Each factory builds a small sub-graph and exposes its entry and exit nodes.

const SPEC_WAVES: OscillatorType[] = ['sine', 'triangle', 'sawtooth', 'square']
const FILTER_MODES: BiquadFilterType[] = ['lowpass', 'highpass', 'bandpass', 'notch']

export interface ModuleInstance {
  /** One AudioNode per input port, in port order. */
  inputs: AudioNode[]
  /** One AudioNode per output port, in port order. */
  outputs: AudioNode[]
  setParam(name: string, value: number, immediate: boolean): void
  dispose(): void
  /** Optional extra controls that only make sense next to the audio (e.g. loading a file). */
  mountUI?(el: HTMLElement): void
}

/** `bus` is where Output modules send the mix (the engine's master). */
type Factory = (ctx: AudioContext, bus: AudioNode) => ModuleInstance

function ramp(ctx: AudioContext, param: AudioParam, v: number, immediate: boolean) {
  if (immediate) param.setValueAtTime(v, ctx.currentTime)
  else param.setTargetAtTime(v, ctx.currentTime, 0.015)
}

/** Equal-power crossfade gains for a 0..1 mix. */
const xfade = (mix: number) => [Math.cos((mix * Math.PI) / 2), Math.sin((mix * Math.PI) / 2)] as const

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = '') {
  const e = document.createElement(tag)
  e.className = cls
  e.textContent = text
  return e
}

export const FACTORIES: Record<string, Factory> = {
  tone(ctx) {
    const osc = ctx.createOscillator()
    const out = ctx.createGain()
    osc.connect(out)
    osc.start()
    return {
      inputs: [],
      outputs: [out],
      setParam(name, v, imm) {
        if (name === 'wave') osc.type = SPEC_WAVES[v] ?? 'sawtooth'
        if (name === 'freq') ramp(ctx, osc.frequency, v, imm)
        if (name === 'gain') ramp(ctx, out.gain, v, imm)
      },
      dispose() {
        osc.stop()
        osc.disconnect()
        out.disconnect()
      },
    }
  },

  input(ctx) {
    const out = ctx.createGain()
    let stream: MediaStream | null = null
    let disposed = false
    let status: HTMLElement | null = null
    const setStatus = (s: string) => status && (status.textContent = s)
    navigator.mediaDevices
      .getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } })
      .then((s) => {
        if (disposed) return s.getTracks().forEach((t) => t.stop())
        stream = s
        ctx.createMediaStreamSource(s).connect(out)
        setStatus(s.getAudioTracks()[0]?.label || 'listening')
      })
      .catch((err) => setStatus(`no input: ${err.message}`))
    return {
      inputs: [],
      outputs: [out],
      setParam(name, v, imm) {
        if (name === 'gain') ramp(ctx, out.gain, v, imm)
      },
      dispose() {
        disposed = true
        stream?.getTracks().forEach((t) => t.stop())
        out.disconnect()
      },
      mountUI(host) {
        status = host.appendChild(el('div', 'status', stream ? 'listening' : 'asking for microphone…'))
      },
    }
  },

  player(ctx) {
    const out = ctx.createGain()
    let buffer: AudioBuffer | null = null
    let src: AudioBufferSourceNode | null = null
    let rate = 1
    let refresh = () => {}
    const stop = () => {
      src?.stop()
      src?.disconnect()
      src = null
      refresh()
    }
    const play = () => {
      stop()
      if (!buffer) return
      src = ctx.createBufferSource()
      src.buffer = buffer
      src.loop = true
      src.playbackRate.value = rate
      src.connect(out)
      src.start()
      refresh()
    }
    return {
      inputs: [],
      outputs: [out],
      setParam(name, v, imm) {
        if (name === 'rate') {
          rate = v
          if (src) ramp(ctx, src.playbackRate, v, imm)
        }
        if (name === 'gain') ramp(ctx, out.gain, v, imm)
      },
      dispose() {
        stop()
        out.disconnect()
      },
      mountUI(host) {
        const pick = el('label', 'file')
        const name = pick.appendChild(el('span', '', 'load audio…'))
        const input = pick.appendChild(el('input', ''))
        input.type = 'file'
        input.accept = 'audio/*'
        const btn = el('button', 'small', 'play')
        refresh = () => {
          btn.textContent = src ? 'stop' : 'play'
          btn.disabled = !buffer
        }
        input.onchange = async () => {
          const f = input.files?.[0]
          if (!f) return
          name.textContent = 'decoding…'
          try {
            buffer = await ctx.decodeAudioData(await f.arrayBuffer())
            name.textContent = f.name
            play()
          } catch {
            name.textContent = 'could not decode file'
          }
          refresh()
        }
        btn.onclick = () => (src ? stop() : play())
        host.append(pick, btn)
        refresh()
      },
    }
  },

  granulator(ctx) {
    const node = new AudioWorkletNode(ctx, 'granulator-processor', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] })
    return {
      inputs: [node],
      outputs: [node],
      setParam(name, v, imm) {
        const p = node.parameters.get(name)
        if (!p) return
        if (name === 'freeze') p.setValueAtTime(v, ctx.currentTime)
        else ramp(ctx, p, v, imm)
      },
      dispose() {
        node.disconnect()
        node.port.postMessage('dispose')
      },
    }
  },

  delay(ctx) {
    const inp = ctx.createGain()
    const dry = ctx.createGain()
    const wet = ctx.createGain()
    const line = ctx.createDelay(4)
    const tone = ctx.createBiquadFilter()
    const fb = ctx.createGain()
    const out = ctx.createGain()
    inp.connect(dry).connect(out)
    inp.connect(line).connect(tone)
    tone.connect(fb).connect(line)
    tone.connect(wet).connect(out)
    return {
      inputs: [inp],
      outputs: [out],
      setParam(name, v, imm) {
        if (name === 'time') ramp(ctx, line.delayTime, v, imm)
        if (name === 'feedback') ramp(ctx, fb.gain, v, imm)
        if (name === 'tone') ramp(ctx, tone.frequency, v, imm)
        if (name === 'mix') {
          const [d, w] = xfade(v)
          ramp(ctx, dry.gain, d, imm)
          ramp(ctx, wet.gain, w, imm)
        }
      },
      dispose() {
        for (const n of [inp, dry, wet, line, tone, fb, out]) n.disconnect()
      },
    }
  },

  filter(ctx) {
    const f = ctx.createBiquadFilter()
    return {
      inputs: [f],
      outputs: [f],
      setParam(name, v, imm) {
        if (name === 'mode') f.type = FILTER_MODES[v] ?? 'lowpass'
        if (name === 'cutoff') ramp(ctx, f.frequency, v, imm)
        if (name === 'q') ramp(ctx, f.Q, v, imm)
      },
      dispose() {
        f.disconnect()
      },
    }
  },

  ringmod(ctx) {
    const inp = ctx.createGain()
    const vca = ctx.createGain()
    const osc = ctx.createOscillator()
    const dry = ctx.createGain()
    const wet = ctx.createGain()
    const out = ctx.createGain()
    vca.gain.value = 0 // the oscillator alone drives the gain: signal × sine
    osc.type = 'sine'
    osc.connect(vca.gain)
    osc.start()
    inp.connect(vca).connect(wet).connect(out)
    inp.connect(dry).connect(out)
    return {
      inputs: [inp],
      outputs: [out],
      setParam(name, v, imm) {
        if (name === 'freq') ramp(ctx, osc.frequency, v, imm)
        if (name === 'mix') {
          const [d, w] = xfade(v)
          ramp(ctx, dry.gain, d, imm)
          ramp(ctx, wet.gain, w, imm)
        }
      },
      dispose() {
        osc.stop()
        for (const n of [inp, vca, osc, dry, wet, out]) n.disconnect()
      },
    }
  },

  mixer(ctx) {
    const ins = [0, 1, 2, 3].map(() => ctx.createGain())
    const master = ctx.createGain()
    for (const g of ins) g.connect(master)
    return {
      inputs: ins,
      outputs: [master],
      setParam(name, v, imm) {
        if (name === 'master') ramp(ctx, master.gain, v, imm)
        const m = /^g(\d)$/.exec(name)
        if (m) ramp(ctx, ins[Number(m[1]) - 1].gain, v, imm)
      },
      dispose() {
        for (const n of [...ins, master]) n.disconnect()
      },
    }
  },

  output(ctx, bus) {
    const vol = ctx.createGain()
    // A brick-wall-ish limiter, because feedback patches can get loud fast.
    const limiter = ctx.createDynamicsCompressor()
    limiter.threshold.value = -3
    limiter.knee.value = 0
    limiter.ratio.value = 20
    limiter.attack.value = 0.002
    limiter.release.value = 0.1
    vol.connect(limiter).connect(bus)
    return {
      inputs: [vol],
      outputs: [],
      setParam(name, v, imm) {
        if (name === 'volume') ramp(ctx, vol.gain, v, imm)
      },
      dispose() {
        vol.disconnect()
        limiter.disconnect()
      },
    }
  },
}
