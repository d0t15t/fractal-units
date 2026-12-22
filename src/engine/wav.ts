// A WAV file from stereo float samples: 32-bit IEEE float, so nothing the
// engine made is lost to rounding. Opens in DAWs, Audacity and macOS players.

export function encodeWav(left: Float32Array, right: Float32Array, sampleRate: number): Blob {
  const frames = Math.min(left.length, right.length)
  const dataBytes = frames * 2 * 4
  const header = new DataView(new ArrayBuffer(58))
  let o = 0
  const str = (s: string) => {
    for (const c of s) header.setUint8(o++, c.charCodeAt(0))
  }
  const u32 = (v: number) => {
    header.setUint32(o, v, true)
    o += 4
  }
  const u16 = (v: number) => {
    header.setUint16(o, v, true)
    o += 2
  }
  str('RIFF')
  u32(50 + dataBytes) // file size minus the first 8 bytes
  str('WAVE')
  str('fmt ')
  u32(18)
  u16(3) // WAVE_FORMAT_IEEE_FLOAT
  u16(2) // channels
  u32(sampleRate)
  u32(sampleRate * 2 * 4) // bytes per second
  u16(2 * 4) // bytes per frame
  u16(32) // bits per sample
  u16(0) // no extension
  str('fact') // required for non-PCM formats
  u32(4)
  u32(frames)
  str('data')
  u32(dataBytes)

  // Interleave L, R. Little-endian floats, which is what every current machine uses natively.
  const data = new Float32Array(frames * 2)
  for (let i = 0; i < frames; i++) {
    data[2 * i] = left[i]
    data[2 * i + 1] = right[i]
  }
  const bytes = new Uint8Array(data.buffer)
  if (new Uint8Array(new Float32Array([1]).buffer)[3] !== 0x3f) {
    // Big-endian host: swap each float's bytes.
    for (let i = 0; i < bytes.length; i += 4) bytes.subarray(i, i + 4).reverse()
  }
  return new Blob([header.buffer, bytes], { type: 'audio/wav' })
}
