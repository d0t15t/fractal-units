//! A plain C ABI over [`Engine`], so the WebAssembly build needs no JS glue:
//! the AudioWorklet calls these exports and reads/writes the engine's input
//! and output blocks directly in wasm memory.
//!
//! Every function taking `e` expects a pointer returned by [`engine_new`].

use crate::Engine;
use crate::modules::describe_json;
use std::sync::OnceLock;

fn eng<'a>(e: *mut Engine) -> &'a mut Engine {
    // SAFETY: the host only passes pointers from `engine_new`, from one thread.
    unsafe { &mut *e }
}

#[unsafe(no_mangle)]
pub extern "C" fn engine_new(sample_rate: f32) -> *mut Engine {
    Box::into_raw(Box::new(Engine::new(sample_rate)))
}

#[unsafe(no_mangle)]
pub extern "C" fn engine_free(e: *mut Engine) {
    if !e.is_null() {
        // SAFETY: as above; the host never uses `e` again.
        drop(unsafe { Box::from_raw(e) });
    }
}

/// 2 × 128 floats: the left block, then the right block.
#[unsafe(no_mangle)]
pub extern "C" fn engine_input_ptr(e: *mut Engine) -> *mut f32 {
    (&mut eng(e).input as *mut crate::Stereo).cast()
}

/// 2 × 128 floats: the left block, then the right block.
#[unsafe(no_mangle)]
pub extern "C" fn engine_output_ptr(e: *mut Engine) -> *mut f32 {
    (&mut eng(e).output as *mut crate::Stereo).cast()
}

#[unsafe(no_mangle)]
pub extern "C" fn engine_process(e: *mut Engine, frames: u32) {
    eng(e).process(frames as usize);
}

#[unsafe(no_mangle)]
pub extern "C" fn engine_add_node(e: *mut Engine, handle: u32, type_index: u32) -> u32 {
    eng(e).add_node(handle, type_index) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn engine_remove_node(e: *mut Engine, handle: u32) {
    eng(e).remove_node(handle);
}

#[unsafe(no_mangle)]
pub extern "C" fn engine_connect(e: *mut Engine, from: u32, out: u32, to: u32, inp: u32) -> u32 {
    eng(e).connect(from, out, to, inp) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn engine_disconnect(e: *mut Engine, from: u32, out: u32, to: u32, inp: u32) {
    eng(e).disconnect(from, out, to, inp);
}

#[unsafe(no_mangle)]
pub extern "C" fn engine_set_param(e: *mut Engine, handle: u32, index: u32, value: f32, immediate: u32) {
    eng(e).set_param(handle, index, value, immediate != 0);
}

/// Add a modulation route or change its depth. `exp` and `steps` describe the
/// target parameter's mapping (see [`crate::graph::ParamRange`]).
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn engine_set_mod(
    e: *mut Engine, from: u32, out: u32, to: u32, param: u32, depth: f32, min: f32, max: f32, exp: u32, steps: u32,
) -> u32 {
    let range = crate::graph::ParamRange { min, max, exp: exp != 0, steps };
    eng(e).set_mod(from, out, to, param, depth, range) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn engine_remove_mod(e: *mut Engine, from: u32, out: u32, to: u32, param: u32) {
    eng(e).remove_mod(from, out, to, param);
}

/// Free removed modules. Never needed inside `engine_process`; call it after
/// applying commands (a native host: off the audio thread).
#[unsafe(no_mangle)]
pub extern "C" fn engine_collect_garbage(e: *mut Engine) {
    eng(e).collect_garbage();
}

#[unsafe(no_mangle)]
pub extern "C" fn engine_command(e: *mut Engine, handle: u32, cmd: u32, arg: f32) {
    eng(e).command(handle, cmd, arg);
}

/// Pointer to room for `frames` stereo frames (left block then right block), or null.
#[unsafe(no_mangle)]
pub extern "C" fn engine_buffer_alloc(e: *mut Engine, handle: u32, frames: u32) -> *mut f32 {
    match eng(e).buffer_mut(handle, frames as usize) {
        Some(b) => b.as_mut_ptr(),
        None => std::ptr::null_mut(),
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn engine_buffer_commit(e: *mut Engine, handle: u32) {
    eng(e).buffer_commit(handle);
}

/// Build a telemetry report and return its length in floats; read it from
/// [`engine_telemetry_ptr`] (call this first: it may move the report).
#[unsafe(no_mangle)]
pub extern "C" fn engine_telemetry(e: *mut Engine) -> u32 {
    eng(e).telemetry().len() as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn engine_telemetry_ptr(e: *mut Engine) -> *const f32 {
    eng(e).last_report().as_ptr()
}

static DESCRIBE: OnceLock<String> = OnceLock::new();

/// UTF-8 JSON describing every module type: name, port counts, param names in index order.
#[unsafe(no_mangle)]
pub extern "C" fn engine_describe_ptr() -> *const u8 {
    DESCRIBE.get_or_init(describe_json).as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn engine_describe_len() -> usize {
    DESCRIBE.get_or_init(describe_json).len()
}
