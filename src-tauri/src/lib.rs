//! Fractal Units as a Mac app: the web UI in Tauri's web view, the audio
//! engine running natively on CoreAudio (`audio.rs`), and the few things a
//! web page can't do on its own (save panels, opening links).

mod audio;

use audio::{Audio, ParamChange, Status};
use fractal_units_engine::graph::ParamRange;
use serde::Deserialize;
use std::sync::atomic::Ordering::Relaxed;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

/// Show the save panel and write the request body to the chosen file.
/// The suggested name comes in the `x-file-name` header (URI-encoded).
/// Returns the path, or None if the user cancelled.
#[tauri::command]
async fn save_file(app: AppHandle, request: Request<'_>) -> Result<Option<String>, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the file's bytes".into());
    };
    let name = request
        .headers()
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .map(|v| urlencoding_decode(v))
        .unwrap_or_else(|| "untitled".into());
    let Some(path) = app.dialog().file().set_file_name(&name).blocking_save_file() else {
        return Ok(None);
    };
    let path = path.into_path().map_err(|e| e.to_string())?;
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(Some(path.display().to_string()))
}

/// Open a web page in the default browser. Only http(s) addresses.
#[tauri::command]
fn open_url(app: AppHandle, url: String) -> Result<(), String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("only web addresses can be opened".into());
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

// ── the engine ─────────────────────────────────────────────────────────

/// The UI's engine messages (`HostMessage` in src/engine/protocol.ts), minus buffers.
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
enum Msg {
    Add { h: u32, t: u32 },
    Remove { h: u32 },
    Connect { a: u32, o: u32, b: u32, i: u32 },
    Disconnect { a: u32, o: u32, b: u32, i: u32 },
    Param { h: u32, p: u32, v: f32, imm: bool },
    Mod { a: u32, o: u32, b: u32, p: u32, d: f32, min: f32, max: f32, exp: bool, steps: u32 },
    Unmod { a: u32, o: u32, b: u32, p: u32 },
    Cmd { h: u32, c: u32, v: f32 },
}

/// The engine's module list, for the UI's check against specs.ts.
#[tauri::command]
fn engine_describe() -> String {
    fractal_units_engine::modules::describe_json()
}

/// Start audio on a device (the default if none) with a new engine. The UI sends the whole patch again afterwards.
#[tauri::command]
async fn audio_start(audio: State<'_, Audio>, device: Option<String>, input: bool) -> Result<Status, String> {
    audio.open(device, input, true)
}

/// Turn the audio input on or off, keeping the engine and the device.
#[tauri::command]
async fn audio_input(audio: State<'_, Audio>, on: bool) -> Result<Status, String> {
    audio.open(None, on, false)
}

#[tauri::command]
async fn audio_pause(audio: State<'_, Audio>, paused: bool) -> Result<(), String> {
    audio.pause(paused)
}

#[tauri::command]
fn audio_devices() -> Vec<String> {
    audio::output_devices()
}

#[tauri::command]
fn audio_dropouts(audio: State<'_, Audio>) -> u32 {
    audio.shared.dropouts.load(Relaxed)
}

/// Apply a batch of messages in order. Parameter changes go to the audio
/// thread through a lock-free ring; the engine is locked only for changes to
/// the patch's structure. Returns the problems, if any.
#[tauri::command]
fn engine_send(audio: State<'_, Audio>, msgs: Vec<Msg>) -> Vec<String> {
    let shared = &audio.shared;
    let mut problems = Vec::new();
    let mut lock = None;
    let mut removed = false;
    for m in msgs {
        if let Msg::Param { h, p, v, imm } = m {
            // Released first, so the audio thread can take the change at its next block.
            lock = None;
            shared.set_param(ParamChange { h, p, v, imm });
            continue;
        }
        let e = lock.get_or_insert_with(|| shared.engine());
        match m {
            Msg::Add { h, t } => {
                if !e.add_node(h, t) {
                    problems.push(format!("engine rejected module type {t}"));
                }
            }
            Msg::Remove { h } => {
                e.remove_node(h);
                removed = true;
            }
            Msg::Connect { a, o, b, i } => {
                e.connect(a, o, b, i);
            }
            Msg::Disconnect { a, o, b, i } => e.disconnect(a, o, b, i),
            Msg::Param { .. } => unreachable!(),
            Msg::Mod { a, o, b, p, d, min, max, exp, steps } => {
                e.set_mod(a, o, b, p, d, ParamRange { min, max, exp, steps });
            }
            Msg::Unmod { a, o, b, p } => e.remove_mod(a, o, b, p),
            Msg::Cmd { h, c, v } => e.command(h, c, v),
        }
    }
    // Removed modules are freed here, on this thread, never on the audio thread.
    if removed {
        lock.get_or_insert_with(|| shared.engine()).collect_garbage();
    }
    problems
}

/// A Looper's audio: the body is little-endian f32, left channel then right;
/// the module's handle is in the `x-handle` header. An empty body clears it.
#[tauri::command]
fn engine_buffer(audio: State<'_, Audio>, request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected raw audio".into());
    };
    let h: u32 = request.headers().get("x-handle").and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok()).ok_or("no handle")?;
    let samples: Vec<f32> = bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
    let frames = samples.len() / 2;
    let mut e = audio.shared.engine();
    let Some(dst) = e.buffer_mut(h, frames) else { return Ok(()) };
    dst.copy_from_slice(&samples[..frames * 2]);
    e.buffer_commit(h);
    Ok(())
}

/// The latest levels, scopes and module data, as little-endian f32s.
#[tauri::command]
fn engine_telemetry(audio: State<'_, Audio>) -> Response {
    Response::new(audio.shared.report_bytes())
}

#[tauri::command]
fn record_start(audio: State<'_, Audio>) -> Result<(), String> {
    audio.start_recording()
}

/// Stop recording; the take comes back as a WAV file.
#[tauri::command]
async fn record_stop(audio: State<'_, Audio>) -> Result<Response, String> {
    audio.stop_recording().map(Response::new)
}

/// Decode %XX escapes (the file name header is URI-encoded so any name survives).
fn urlencoding_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Debug builds only: the page reports what it found after loading, so a
/// run from the terminal shows whether the web side works in this web view.
#[cfg(debug_assertions)]
#[tauri::command]
fn report(msg: String) {
    log::info!("page: {msg}");
}

#[cfg(debug_assertions)]
const REPORT_JS: &str = r#"setTimeout(() => window.__TAURI_INTERNALS__.invoke('report', { msg: JSON.stringify({
  title: document.title,
  version: document.querySelector('#version')?.textContent ?? null,
  start: !!document.querySelector('#start'),
  audioWorklet: typeof AudioWorkletNode === 'function',
  wasm: typeof WebAssembly === 'object',
  indexedDB: typeof indexedDB === 'object',
}) }), 1500)"#;

/// Debug builds with FRACTAL_UNITS_SELFTEST and FRACTAL_UNITS_MUTE set: drive
/// the app through the native engine (muted) and report what it measured.
#[cfg(debug_assertions)]
const SELFTEST_JS: &str = r#"(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const say = (o) => window.__TAURI_INTERNALS__.invoke('report', { msg: JSON.stringify(o) });
  try {
    await wait(1000);
    window.confirm = () => true;
    document.querySelector('#start').click();
    await wait(2500);
    const { patch, engine } = window.app;
    const sel = document.querySelector('#examples');
    sel.value = 'starter'; sel.dispatchEvent(new Event('change'));
    await wait(2500);
    const levels = () => Object.fromEntries(patch.doc.nodes.filter((n) => n.type !== 'output')
      .map((n) => [n.type, +(engine.telemetry.port(n.id, 0)?.rms ?? -1).toFixed(3)]));
    const before = levels();
    const rec = engine.recorder();
    await rec.start(); await wait(2000);
    const wav = new Float32Array((await (await rec.stop()).arrayBuffer()).slice(44));
    let sum = 0; for (const v of wav) sum += v * v;
    const recRms = +Math.sqrt(sum / Math.max(1, wav.length)).toFixed(3);
    // Topology changes: remove the granulator, then undo it, while playing.
    const gran = patch.doc.nodes.find((n) => n.type === 'granulator');
    patch.removeNode(gran.id); await wait(800);
    const without = levels();
    window.app.undo.undo(); await wait(1500);
    const back = levels();
    // A morph sweep: many parameter messages.
    for (let i = 0; i <= 40; i++) { patch.setCursor(i / 40, 0.5); await wait(25); }
    const dropouts = await window.__TAURI_INTERNALS__.invoke('audio_dropouts');
    const devices = await engine.devices();
    say({ engine: engine.name, running: engine.running, rate: engine.sampleRate, device: engine.currentDevice,
      before, recSeconds: +(wav.length / 2 / engine.sampleRate).toFixed(2), recRms, without, back, dropouts, devices: devices.length });
  } catch (e) { say({ error: String(e && e.stack || e) }); }
})()"#;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Audio::new())
        .invoke_handler(tauri::generate_handler![
            save_file,
            open_url,
            engine_describe,
            audio_start,
            audio_input,
            audio_devices,
            audio_pause,
            audio_dropouts,
            engine_send,
            engine_buffer,
            engine_telemetry,
            record_start,
            record_stop,
            #[cfg(debug_assertions)]
            report
        ])
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(tauri_plugin_log::Builder::default().level(log::LevelFilter::Info).build())?;
            }
            Ok(())
        })
        .on_page_load(|_webview, _payload| {
            #[cfg(debug_assertions)]
            if matches!(_payload.event(), tauri::webview::PageLoadEvent::Finished) {
                log::info!("loaded {}", _payload.url());
                let _ = _webview.eval(REPORT_JS);
                if std::env::var_os("FRACTAL_UNITS_SELFTEST").is_some() && std::env::var_os("FRACTAL_UNITS_MUTE").is_some() {
                    let _ = _webview.eval(SELFTEST_JS);
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running Fractal Units");
}

#[cfg(test)]
mod tests {
    #[test]
    fn decodes_file_names() {
        assert_eq!(super::urlencoding_decode("my%20patch%E2%80%99s.wav"), "my patch’s.wav");
        assert_eq!(super::urlencoding_decode("plain.json"), "plain.json");
        assert_eq!(super::urlencoding_decode("bad%zz%2"), "bad%zz%2");
    }
}
