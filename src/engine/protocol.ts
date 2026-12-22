// Messages from the main thread to the WASM host worklet. Node handles are
// chosen by the main thread so commands can stream without replies.
// Type and param indices follow the Rust registry (engine/src/modules/mod.rs).

export type HostMessage =
  | { op: 'add'; h: number; t: number }
  | { op: 'remove'; h: number }
  | { op: 'connect'; a: number; o: number; b: number; i: number }
  | { op: 'disconnect'; a: number; o: number; b: number; i: number }
  | { op: 'param'; h: number; p: number; v: number; imm: boolean }
  /** Add a modulation route or change its depth; min/max/exp/steps describe the target param. */
  | { op: 'mod'; a: number; o: number; b: number; p: number; d: number; min: number; max: number; exp: boolean; steps: number }
  | { op: 'unmod'; a: number; o: number; b: number; p: number }
  | { op: 'cmd'; h: number; c: number; v: number }
  | { op: 'buffer'; h: number; l: Float32Array; r: Float32Array }

/** Messages from the host worklet to the main thread. */
export type HostReply = { error: string } | { telemetry: Float32Array }

/** Player commands (match CMD_* in the Rust registry). */
export const CMD_PLAY = 1
export const CMD_RESTART = 2

/** The C ABI exported by the engine (engine/src/ffi.rs). */
export interface EngineExports {
  memory: WebAssembly.Memory
  engine_new(sampleRate: number): number
  engine_input_ptr(e: number): number
  engine_output_ptr(e: number): number
  engine_process(e: number, frames: number): void
  engine_add_node(e: number, h: number, t: number): number
  engine_remove_node(e: number, h: number): void
  engine_connect(e: number, a: number, o: number, b: number, i: number): number
  engine_disconnect(e: number, a: number, o: number, b: number, i: number): void
  engine_set_param(e: number, h: number, p: number, v: number, imm: number): void
  engine_command(e: number, h: number, c: number, v: number): void
  engine_set_mod(e: number, a: number, o: number, b: number, p: number, d: number, min: number, max: number, exp: number, steps: number): number
  engine_remove_mod(e: number, a: number, o: number, b: number, p: number): void
  engine_buffer_alloc(e: number, h: number, frames: number): number
  engine_buffer_commit(e: number, h: number): void
  engine_collect_garbage(e: number): void
  engine_telemetry(e: number): number
  engine_telemetry_ptr(e: number): number
  engine_describe_ptr(): number
  engine_describe_len(): number
}

export interface ModuleDescription { type: string; inputs: number; outputs: number; params: string[] }
