//! The Fractal Units audio engine: a graph of modules processed in fixed blocks.
//!
//! It is host-agnostic. In the browser it is compiled to WebAssembly and
//! driven from an AudioWorklet through the C ABI in [`ffi`]; a native host
//! (e.g. `cpal` inside a Tauri app) can drive the same [`Engine`] directly.

pub mod dsp;
pub mod ffi;
pub mod graph;
pub mod modules;
pub mod telemetry;

/// Frames per processing block. Matches the Web Audio render quantum.
pub const BLOCK: usize = 128;

/// One block of stereo audio: `[left, right]`.
pub type Stereo = [[f32; BLOCK]; 2];

pub const SILENT: Stereo = [[0.0; BLOCK]; 2];

pub use graph::Engine;
