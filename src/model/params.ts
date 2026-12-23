// Parameter descriptions and the maths for mapping between real values and
// the normalised 0..1 space used by sliders and by preset morphing.

export interface ParamSpec {
  name: string
  label: string
  min: number
  max: number
  default: number
  /** 'exp' for frequencies, times and other values heard on a log scale. */
  curve?: 'lin' | 'exp'
  unit?: string
  /** Discrete choice; the value is the option's index (min 0, max length-1). */
  options?: string[]
  /** Edited by the module's own editor (see `ModuleSpec.ui`), not by a slider. */
  hidden?: boolean
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n))

export function clampParam(p: ParamSpec, v: number): number {
  const c = Math.min(p.max, Math.max(p.min, v))
  return p.options ? Math.round(c) : c
}

export function toNorm(p: ParamSpec, v: number): number {
  if (p.options) return p.options.length > 1 ? v / (p.options.length - 1) : 0
  if (p.curve === 'exp') return clamp01(Math.log(v / p.min) / Math.log(p.max / p.min))
  return clamp01((v - p.min) / (p.max - p.min))
}

export function fromNorm(p: ParamSpec, n: number): number {
  n = clamp01(n)
  if (p.options) return Math.round(n * (p.options.length - 1))
  if (p.curve === 'exp') return p.min * Math.pow(p.max / p.min, n)
  return p.min + n * (p.max - p.min)
}

export function formatParam(p: ParamSpec, v: number): string {
  if (p.options) return p.options[v] ?? String(v)
  const a = Math.abs(v)
  const s = (a >= 1000 ? (v / 1000).toFixed(1) + 'k' : a >= 100 ? v.toFixed(0) : a >= 10 ? v.toFixed(1) : v.toFixed(2)).replace(/^-(0[.0k]*)$/, '$1') // no "-0.00"
  return p.unit ? `${s} ${p.unit}` : s
}
