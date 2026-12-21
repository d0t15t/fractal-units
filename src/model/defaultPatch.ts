import type { Patch } from './patch'

/** A small starter patch with two presets, so the morph surface does something straight away. */
export function buildDefaultPatch(patch: Patch) {
  const tone = patch.addNode('tone', 40, 40, { params: { freq: 110, gain: 0.25 } })
  const filter = patch.addNode('filter', 280, 40, { params: { cutoff: 900, q: 4 } })
  const gran = patch.addNode('granulator', 520, 40, { params: { density: 30, jitter: 3 } })
  const delay = patch.addNode('delay', 760, 40)
  const out = patch.addNode('output', 1000, 40)
  patch.connect(tone.id, 0, filter.id, 0)
  patch.connect(filter.id, 0, gran.id, 0)
  patch.connect(gran.id, 0, delay.id, 0)
  patch.connect(delay.id, 0, out.id, 0)

  const a = { x: 0.25, y: 0.3 }
  const b = { x: 0.75, y: 0.7 }
  patch.setCursor(a.x, a.y)
  patch.capturePreset()

  patch.setCursor(b.x, b.y)
  patch.setParam(tone.id, 'freq', 55)
  patch.setParam(filter.id, 'cutoff', 3200)
  patch.setParam(gran.id, 'size', 420)
  patch.setParam(gran.id, 'density', 9)
  patch.setParam(gran.id, 'spread', 2)
  patch.setParam(gran.id, 'jitter', 7)
  patch.setParam(delay.id, 'time', 0.75)
  patch.setParam(delay.id, 'feedback', 0.7)
  patch.capturePreset()

  patch.setCursor(a.x, a.y)
}
