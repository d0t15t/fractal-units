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

/// Counts allocations and frees on the current thread, so tests can prove the
/// real-time paths don't make any.
#[cfg(test)]
pub(crate) mod alloc_count {
    use std::alloc::{GlobalAlloc, Layout, System};
    use std::cell::Cell;

    thread_local! {
        static ON: Cell<bool> = const { Cell::new(false) };
        static COUNT: Cell<usize> = const { Cell::new(0) };
    }

    fn bump() {
        let _ = ON.try_with(|on| {
            if on.get() {
                COUNT.with(|c| c.set(c.get() + 1));
            }
        });
    }

    struct Counting;

    // SAFETY: forwards every call to the system allocator unchanged.
    unsafe impl GlobalAlloc for Counting {
        unsafe fn alloc(&self, l: Layout) -> *mut u8 {
            bump();
            unsafe { System.alloc(l) }
        }
        unsafe fn alloc_zeroed(&self, l: Layout) -> *mut u8 {
            bump();
            unsafe { System.alloc_zeroed(l) }
        }
        unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
            bump();
            unsafe { System.dealloc(p, l) }
        }
        unsafe fn realloc(&self, p: *mut u8, l: Layout, size: usize) -> *mut u8 {
            bump();
            unsafe { System.realloc(p, l, size) }
        }
    }

    #[global_allocator]
    static ALLOCATOR: Counting = Counting;

    /// Run `f` and return its result with the number of allocations, frees and
    /// reallocations it made on this thread.
    pub fn count<R>(f: impl FnOnce() -> R) -> (R, usize) {
        COUNT.with(|c| c.set(0));
        ON.with(|on| on.set(true));
        let r = f();
        ON.with(|on| on.set(false));
        (r, COUNT.with(|c| c.get()))
    }
}
