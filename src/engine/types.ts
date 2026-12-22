/** What the app needs from an audio engine. Engines follow the patch's events themselves. */
export interface AudioEngine {
  /** Short name shown in the toolbar. */
  readonly name: string
  readonly running: boolean
  /** The context and the node carrying the final mix, once started (for recording). */
  readonly context: AudioContext | null
  readonly output: AudioNode | null
  /** Must be called from a user gesture (browsers block audio until then). */
  start(): Promise<void>
  toggle(): Promise<void>
  /** Add controls that only make sense next to the audio (loading a file, input status). */
  mountUI(id: string, el: HTMLElement): void
}
