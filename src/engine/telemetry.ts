// What the engine reports back for the UI: each output port's level and a
// short waveform, and module-specific data (the granulator's grains).
// The layout is defined in engine/src/telemetry.rs; decodeTelemetry must match it.

export const KIND_PORT = 0
export const KIND_EXTRA = 1

export interface PortLevel {
  /** Largest absolute sample since the previous report. */
  peak: number
  rms: number
  /** About 25 ms of the signal (mono), oldest sample first. */
  scope: Float32Array
}

/** Latest levels per node, updated whenever a report arrives. Engines without telemetry have none. */
export class Telemetry {
  private ports = new Map<string, PortLevel[]>()
  private extras = new Map<string, Float32Array>()
  /** Bumped on every report, so drawing code can skip frames with nothing new. */
  version = 0

  port(nodeId: string, out: number): PortLevel | undefined {
    return this.ports.get(nodeId)?.[out]
  }

  extra(nodeId: string): Float32Array | undefined {
    return this.extras.get(nodeId)
  }

  /** Replace everything with a decoded report. `idOf` maps engine handles to node ids. */
  update(report: Float32Array, idOf: (handle: number) => string | undefined) {
    this.ports.clear()
    this.extras.clear()
    let i = 0
    while (i + 3 <= report.length) {
      const handle = report[i]
      const kind = report[i + 1]
      const len = report[i + 2]
      const payload = report.subarray(i + 3, i + 3 + len)
      i += 3 + len
      const id = idOf(handle)
      if (!id || payload.length < len) continue
      if (kind === KIND_PORT) {
        const list = this.ports.get(id) ?? []
        list[payload[0]] = { peak: payload[1], rms: payload[2], scope: payload.subarray(3) }
        this.ports.set(id, list)
      } else if (kind === KIND_EXTRA) {
        this.extras.set(id, payload)
      }
    }
    this.version++
  }

  clear() {
    this.ports.clear()
    this.extras.clear()
    this.version++
  }
}
