import type { Telemetry } from './telemetry'

/** A recording of the engine's output in progress. */
export interface Recording {
  readonly recording: boolean
  readonly seconds: number
  /** Approximate size of the file so far. */
  readonly bytes: number
  start(): Promise<void>
  /** Stop and return the take as a WAV file. */
  stop(): Promise<Blob>
}

/** What the app needs from an audio engine. Engines follow the patch's events themselves. */
export interface AudioEngine {
  /** Short name shown in the toolbar. */
  readonly name: string
  readonly running: boolean
  /** The context and the node carrying the final mix, once started (for recording). */
  readonly context: AudioContext | null
  readonly output: AudioNode | null
  /** Levels, scopes and module data for the UI, if this engine reports them. */
  readonly telemetry: Telemetry | null
  /** Must be called from a user gesture (browsers block audio until then). */
  start(): Promise<void>
  toggle(): Promise<void>
  /** Something that records the output, once started. */
  recorder(): Recording | null
  /** Add controls that only make sense next to the audio (loading a file, input status). */
  mountUI(id: string, el: HTMLElement): void
}
