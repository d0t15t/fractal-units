//! Native audio for the Mac app: the engine runs on CoreAudio through cpal.
//!
//! Threads:
//! - The audio callback renders the engine in 128-frame blocks. It never
//!   waits and never allocates: it only `try_lock`s the engine, and if a
//!   command holds the lock at that moment the block is silent (counted in
//!   `dropouts`). Parameter changes, input and recording go through
//!   lock-free rings, and it builds the telemetry report itself, so the lock
//!   is only taken for changes to the patch's structure.
//! - Tauri's command threads apply those changes under the lock. Anything
//!   that allocates (adding modules, loading audio, dropping removed modules)
//!   happens there, never on the audio thread.
//! - A control thread owns the cpal streams, which can't move between threads.

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use fractal_units_engine::{BLOCK, Engine};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering::Relaxed};
use std::sync::{Arc, Mutex, MutexGuard, mpsc};
use std::thread::JoinHandle;
use std::time::Duration;

/// Seconds of audio the recording ring holds before its writer drains it.
const REC_RING_SECONDS: usize = 4;
/// Seconds of input the input ring holds.
const IN_RING_SECONDS: usize = 1;
/// Parameter changes waiting for the next block.
const PARAM_RING: usize = 16_384;
/// Telemetry reports per second, built on the audio thread.
const REPORTS_PER_SECOND: f32 = 30.0;
/// Room for a report: enough for hundreds of modules (a bigger one is skipped).
const REPORT_CAPACITY: usize = 1 << 18;

/// A parameter change on its way to the audio thread.
#[derive(Clone, Copy, Default)]
pub struct ParamChange {
    pub h: u32,
    pub p: u32,
    pub v: f32,
    pub imm: bool,
}

pub struct Shared {
    engine: Mutex<Engine>,
    /// Blocks the audio callback rendered as silence because a command held the engine.
    pub dropouts: AtomicU32,
    /// Debug builds: render (so levels and recordings work) but send silence to the device.
    mute: bool,
    recording: AtomicBool,
    /// The recording ring's reading end (the audio callback holds the writing end).
    rec_ring: Mutex<Option<rtrb::Consumer<f32>>>,
    rec_writer: Mutex<Option<JoinHandle<Vec<f32>>>>,
    /// The writing end of the parameter ring (the audio callback reads it).
    params: Mutex<Option<rtrb::Producer<ParamChange>>>,
    /// The latest telemetry report, written by the audio callback (try_lock only).
    report: Mutex<Vec<f32>>,
    /// True while the streams are paused or closed: commands apply everything directly.
    paused: AtomicBool,
}

impl Shared {
    fn new(mute: bool) -> Self {
        Self {
            engine: Mutex::new(Engine::new(48_000.0)),
            dropouts: AtomicU32::new(0),
            mute,
            recording: AtomicBool::new(false),
            rec_ring: Mutex::new(None),
            rec_writer: Mutex::new(None),
            params: Mutex::new(None),
            report: Mutex::new(Vec::with_capacity(REPORT_CAPACITY)),
            paused: AtomicBool::new(true),
        }
    }

    /// The engine, for commands (never called from the audio callback).
    pub fn engine(&self) -> MutexGuard<'_, Engine> {
        self.engine.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Set a parameter: through the ring to the audio thread, or directly
    /// (under the lock) when audio isn't running or the ring is full.
    pub fn set_param(&self, c: ParamChange) {
        if !self.paused.load(Relaxed) {
            if let Some(ring) = self.params.lock().unwrap_or_else(|p| p.into_inner()).as_mut() {
                if ring.push(c).is_ok() {
                    return;
                }
            }
        }
        self.engine().set_param(c.h, c.p, c.v, c.imm);
    }

    /// The latest telemetry report, little-endian f32s.
    pub fn report_bytes(&self) -> Vec<u8> {
        let r = self.report.lock().unwrap_or_else(|p| p.into_inner());
        let mut bytes = Vec::with_capacity(r.len() * 4);
        for v in r.iter() {
            bytes.extend_from_slice(&v.to_le_bytes());
        }
        bytes
    }
}

/// Renders the engine block by block into whatever buffer sizes the device asks for.
struct Render {
    shared: Arc<Shared>,
    /// The current block, left then right.
    block: [f32; BLOCK * 2],
    pos: usize,
    input: rtrb::Consumer<f32>,
    rec: rtrb::Producer<f32>,
    params: rtrb::Consumer<ParamChange>,
    report_every: u32,
    until_report: u32,
}

impl Render {
    fn fill(&mut self, out: &mut [f32], channels: usize) {
        let recording = self.shared.recording.load(Relaxed);
        for frame in out.chunks_mut(channels) {
            if self.pos == BLOCK {
                self.render_block();
                self.pos = 0;
            }
            let (l, r) = (self.block[self.pos], self.block[BLOCK + self.pos]);
            self.pos += 1;
            if recording && self.rec.slots() >= 2 {
                let _ = self.rec.push(l);
                let _ = self.rec.push(r);
            }
            let (l, r) = if self.shared.mute { (0.0, 0.0) } else { (l, r) };
            if channels == 1 {
                frame[0] = 0.5 * (l + r);
            } else {
                frame[0] = l;
                frame[1] = r;
                for s in &mut frame[2..] {
                    *s = 0.0;
                }
            }
        }
    }

    fn render_block(&mut self) {
        // Take the input first, so its ring keeps moving even if the engine is busy.
        let mut input = fractal_units_engine::SILENT;
        for f in 0..BLOCK {
            if self.input.slots() < 2 {
                break;
            }
            input[0][f] = self.input.pop().unwrap_or(0.0);
            input[1][f] = self.input.pop().unwrap_or(0.0);
        }
        match self.shared.engine.try_lock() {
            Ok(mut e) => {
                while let Ok(c) = self.params.pop() {
                    e.set_param(c.h, c.p, c.v, c.imm);
                }
                e.input = input;
                e.process(BLOCK);
                self.block[..BLOCK].copy_from_slice(&e.output[0]);
                self.block[BLOCK..].copy_from_slice(&e.output[1]);
                self.until_report = self.until_report.saturating_sub(1);
                if self.until_report == 0 {
                    // Like the worklet: build the report here, hand it over if the slot is free.
                    if let Ok(mut slot) = self.shared.report.try_lock() {
                        self.until_report = self.report_every;
                        let r = e.telemetry();
                        if r.len() <= slot.capacity() {
                            slot.clear();
                            slot.extend_from_slice(r); // within capacity: no allocation
                        }
                    }
                }
            }
            Err(_) => {
                self.block.fill(0.0);
                self.shared.dropouts.fetch_add(1, Relaxed);
            }
        }
    }
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub sample_rate: f32,
    pub device: String,
    /// The input device in use, if any.
    pub input: Option<String>,
    /// Why input isn't running, if it was asked for and failed.
    pub input_error: Option<String>,
    pub channels: u16,
    pub dropouts: u32,
}

enum Control {
    /// Open the output (and input) streams. `fresh`: start a new engine at the device's rate.
    Open { device: Option<String>, input: bool, fresh: bool, reply: mpsc::Sender<Result<Status, String>> },
    /// Stop or restart the streams, keeping everything else.
    Pause { paused: bool, reply: mpsc::Sender<Result<(), String>> },
}

pub struct Audio {
    pub shared: Arc<Shared>,
    control: Mutex<mpsc::Sender<Control>>,
}

impl Audio {
    pub fn new() -> Self {
        let mute = cfg!(debug_assertions) && std::env::var_os("FRACTAL_UNITS_MUTE").is_some();
        let shared = Arc::new(Shared::new(mute));
        let (tx, rx) = mpsc::channel();
        let s = shared.clone();
        std::thread::Builder::new()
            .name("audio-control".into())
            .spawn(move || control_thread(s, rx))
            .expect("audio control thread");
        Self { shared, control: Mutex::new(tx) }
    }

    /// Open (or reopen) the streams; see `Control::Open`.
    pub fn open(&self, device: Option<String>, input: bool, fresh: bool) -> Result<Status, String> {
        let (reply, rx) = mpsc::channel();
        self.control
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .send(Control::Open { device, input, fresh, reply })
            .map_err(|e| e.to_string())?;
        rx.recv().map_err(|e| e.to_string())?
    }

    pub fn pause(&self, paused: bool) -> Result<(), String> {
        let (reply, rx) = mpsc::channel();
        self.control
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .send(Control::Pause { paused, reply })
            .map_err(|e| e.to_string())?;
        rx.recv().map_err(|e| e.to_string())?
    }

    pub fn start_recording(&self) -> Result<(), String> {
        let s = &self.shared;
        let mut writer = s.rec_writer.lock().unwrap_or_else(|p| p.into_inner());
        if writer.is_some() {
            return Ok(());
        }
        let shared = s.clone();
        // Drain whatever is left from an earlier take, then start.
        if let Some(ring) = s.rec_ring.lock().unwrap_or_else(|p| p.into_inner()).as_mut() {
            while ring.pop().is_ok() {}
        }
        s.recording.store(true, Relaxed);
        *writer = Some(std::thread::spawn(move || {
            let mut samples = Vec::new();
            loop {
                let done = !shared.recording.load(Relaxed);
                if let Some(ring) = shared.rec_ring.lock().unwrap_or_else(|p| p.into_inner()).as_mut() {
                    while let Ok(v) = ring.pop() {
                        samples.push(v);
                    }
                }
                if done {
                    return samples;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
        }));
        Ok(())
    }

    /// Stop recording and return the take as a 32-bit float stereo WAV file.
    pub fn stop_recording(&self) -> Result<Vec<u8>, String> {
        let s = &self.shared;
        let writer = s.rec_writer.lock().unwrap_or_else(|p| p.into_inner()).take().ok_or("not recording")?;
        // Let the callback push what it already has, then stop.
        std::thread::sleep(Duration::from_millis(30));
        s.recording.store(false, Relaxed);
        let samples = writer.join().map_err(|_| "the recording thread failed")?;
        let rate = s.engine().sample_rate();
        Ok(wav_f32_stereo(&samples, rate as u32))
    }
}

fn control_thread(shared: Arc<Shared>, rx: mpsc::Receiver<Control>) {
    // Kept here: cpal streams can't move to another thread, and dropping them stops them.
    let mut streams: Vec<cpal::Stream> = Vec::new();
    let mut current: Option<String> = None;
    for msg in rx {
        match msg {
            Control::Open { device, input, fresh, reply } => {
                shared.paused.store(true, Relaxed);
                streams.clear();
                let device = device.or_else(|| current.clone());
                let result = open_streams(&shared, device.as_deref(), input, fresh, &mut streams);
                if let Ok(status) = &result {
                    current = Some(status.device.clone());
                }
                let _ = reply.send(result);
            }
            Control::Pause { paused, reply } => {
                shared.paused.store(paused, Relaxed);
                let result = streams.iter().try_for_each(|s| {
                    if paused { s.pause().map_err(|e| e.to_string()) } else { s.play().map_err(|e| e.to_string()) }
                });
                let _ = reply.send(result);
            }
        }
    }
}

fn open_streams(shared: &Arc<Shared>, device: Option<&str>, want_input: bool, fresh: bool, streams: &mut Vec<cpal::Stream>) -> Result<Status, String> {
    let host = cpal::default_host();
    let out = match device {
        Some(name) => host
            .output_devices()
            .map_err(|e| e.to_string())?
            .find(|d| d.name().ok().as_deref() == Some(name))
            .or_else(|| host.default_output_device()),
        None => host.default_output_device(),
    }
    .ok_or("no audio output device")?;
    let config = out.default_output_config().map_err(|e| e.to_string())?;
    if config.sample_format() != cpal::SampleFormat::F32 {
        return Err(format!("the output device wants {:?} samples; only 32-bit float is supported", config.sample_format()));
    }
    let rate = config.sample_rate();
    let channels = config.channels();
    let config: cpal::StreamConfig = config.into();

    if fresh || shared.engine().sample_rate() != rate.0 as f32 {
        // The old engine is dropped here, on this thread.
        *shared.engine() = Engine::new(rate.0 as f32);
    }

    let (in_tx, in_rx) = rtrb::RingBuffer::<f32>::new(rate.0 as usize * 2 * IN_RING_SECONDS);
    let (rec_tx, rec_rx) = rtrb::RingBuffer::<f32>::new(rate.0 as usize * 2 * REC_RING_SECONDS);
    *shared.rec_ring.lock().unwrap_or_else(|p| p.into_inner()) = Some(rec_rx);

    let (param_tx, param_rx) = rtrb::RingBuffer::<ParamChange>::new(PARAM_RING);
    *shared.params.lock().unwrap_or_else(|p| p.into_inner()) = Some(param_tx);
    let report_every = ((rate.0 as f32 / BLOCK as f32 / REPORTS_PER_SECOND).round() as u32).max(1);
    let mut render = Render {
        shared: shared.clone(),
        block: [0.0; BLOCK * 2],
        pos: BLOCK,
        input: in_rx,
        rec: rec_tx,
        params: param_rx,
        report_every,
        until_report: report_every,
    };
    let ch = channels as usize;
    let stream = out
        .build_output_stream(&config, move |data: &mut [f32], _| render.fill(data, ch), |e| log::error!("output stream: {e}"), None)
        .map_err(|e| e.to_string())?;
    stream.play().map_err(|e| e.to_string())?;
    streams.push(stream);
    shared.paused.store(false, Relaxed);

    let mut status = Status {
        sample_rate: rate.0 as f32,
        device: out.name().unwrap_or_else(|_| "output".into()),
        channels,
        dropouts: shared.dropouts.load(Relaxed),
        ..Default::default()
    };
    if want_input {
        match open_input(&host, rate, in_tx) {
            Ok((stream, name)) => {
                streams.push(stream);
                status.input = Some(name);
            }
            Err(e) => status.input_error = Some(e),
        }
    }
    Ok(status)
}

/// The default input at the output's sample rate, pushing stereo frames into the input ring.
fn open_input(host: &cpal::Host, rate: cpal::SampleRate, mut ring: rtrb::Producer<f32>) -> Result<(cpal::Stream, String), String> {
    let dev = host.default_input_device().ok_or("no audio input device")?;
    let name = dev.name().unwrap_or_else(|_| "input".into());
    let supported = dev
        .supported_input_configs()
        .map_err(|e| e.to_string())?
        .find(|c| c.sample_format() == cpal::SampleFormat::F32 && c.min_sample_rate() <= rate && rate <= c.max_sample_rate())
        .ok_or_else(|| format!("{name} can't run at {} Hz", rate.0))?;
    let channels = supported.channels() as usize;
    let config: cpal::StreamConfig = supported.with_sample_rate(rate).into();
    let stream = dev
        .build_input_stream(
            &config,
            move |data: &[f32], _| {
                for frame in data.chunks(channels) {
                    if ring.slots() < 2 {
                        return; // the engine isn't keeping up: drop the rest
                    }
                    let l = frame[0];
                    let r = if channels > 1 { frame[1] } else { l };
                    let _ = ring.push(l);
                    let _ = ring.push(r);
                }
            },
            |e| log::error!("input stream: {e}"),
            None,
        )
        .map_err(|e| e.to_string())?;
    stream.play().map_err(|e| e.to_string())?;
    Ok((stream, name))
}

/// Output device names, the default one first.
pub fn output_devices() -> Vec<String> {
    let host = cpal::default_host();
    let default = host.default_output_device().and_then(|d| d.name().ok());
    let mut names: Vec<String> = host.output_devices().map(|it| it.filter_map(|d| d.name().ok()).collect()).unwrap_or_default();
    if let Some(d) = &default {
        names.retain(|n| n != d);
        names.insert(0, d.clone());
    }
    names
}

/// A 32-bit float stereo WAV file from interleaved samples.
pub fn wav_f32_stereo(samples: &[f32], rate: u32) -> Vec<u8> {
    let data_len = (samples.len() * 4) as u32;
    let mut out = Vec::with_capacity(44 + data_len as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&3u16.to_le_bytes()); // IEEE float
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&(rate * 8).to_le_bytes());
    out.extend_from_slice(&8u16.to_le_bytes());
    out.extend_from_slice(&32u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    for s in samples {
        out.extend_from_slice(&s.to_le_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn render_with(shared: Arc<Shared>) -> (Render, rtrb::Producer<f32>, rtrb::Consumer<f32>) {
        let (in_tx, in_rx) = rtrb::RingBuffer::new(4096);
        let (rec_tx, rec_rx) = rtrb::RingBuffer::new(1 << 16);
        let (param_tx, param_rx) = rtrb::RingBuffer::new(1024);
        *shared.params.lock().unwrap() = Some(param_tx);
        shared.paused.store(false, Relaxed);
        let render = Render { shared, block: [0.0; BLOCK * 2], pos: BLOCK, input: in_rx, rec: rec_tx, params: param_rx, report_every: 4, until_report: 4 };
        (render, in_tx, rec_rx)
    }

    fn shared() -> Arc<Shared> {
        Arc::new(Shared::new(false))
    }

    #[test]
    fn parameter_changes_reach_the_engine_without_the_lock() {
        let s = shared();
        tone_patch(&mut s.engine());
        let (mut r, _, _) = render_with(s.clone());
        let mut out = vec![0.0f32; BLOCK * 2 * 8];
        r.fill(&mut out, 2);
        assert!(out.iter().any(|v| v.abs() > 0.1));
        // Silence the tone through the ring: it lands at the next block.
        s.set_param(ParamChange { h: 1, p: 2, v: 0.0, imm: true });
        r.fill(&mut out, 2);
        let tail = &out[out.len() - BLOCK * 2..];
        let peak = tail.iter().fold(0.0f32, |m, v| m.max(v.abs()));
        assert!(peak < 0.01, "the tone should be gone (the master DC blocker leaves a tiny tail), peak {peak}");
    }

    #[test]
    fn telemetry_is_built_on_the_audio_thread() {
        let s = shared();
        tone_patch(&mut s.engine());
        let (mut r, _, _) = render_with(s.clone());
        assert!(s.report_bytes().is_empty());
        let mut out = vec![0.0f32; BLOCK * 2 * 8];
        r.fill(&mut out, 2);
        assert!(!s.report_bytes().is_empty());
    }

    /// Builds tone → output in the engine, the way the UI's messages do.
    fn tone_patch(e: &mut Engine) {
        let names: Vec<String> = serde_json::from_str::<Vec<serde_json::Value>>(&fractal_units_engine::modules::describe_json())
            .unwrap()
            .iter()
            .map(|d| d["type"].as_str().unwrap().to_string())
            .collect();
        let idx = |t: &str| names.iter().position(|n| n == t).unwrap() as u32;
        assert!(e.add_node(1, idx("tone")));
        assert!(e.add_node(2, idx("output")));
        e.set_param(1, 0, 0.0, true); // sine
        e.set_param(1, 1, 1000.0, true);
        e.set_param(1, 2, 0.5, true);
        e.set_param(2, 0, 1.0, true);
        assert!(e.connect(1, 0, 2, 0));
    }

    #[test]
    fn renders_any_buffer_size_into_any_channel_count() {
        let s = shared();
        tone_patch(&mut s.engine());
        let (mut r, _, _) = render_with(s.clone());
        // Odd buffer sizes, four channels: the first two get the sound, the rest silence.
        let mut out = vec![1.0f32; 300 * 4];
        r.fill(&mut out, 4);
        r.fill(&mut out, 4);
        let left: Vec<f32> = out.chunks(4).map(|f| f[0]).collect();
        assert!(left.iter().any(|v| v.abs() > 0.1), "no sound");
        assert!(out.chunks(4).all(|f| f[2] == 0.0 && f[3] == 0.0));
        assert_eq!(s.dropouts.load(Relaxed), 0);
    }

    #[test]
    fn a_busy_engine_gives_silence_not_a_wait() {
        let s = shared();
        tone_patch(&mut s.engine());
        let (mut r, _, _) = render_with(s.clone());
        let guard = s.engine();
        let mut out = vec![1.0f32; BLOCK * 2];
        r.fill(&mut out, 2); // must return at once even though the lock is held
        drop(guard);
        assert!(out.iter().all(|v| *v == 0.0));
        assert_eq!(s.dropouts.load(Relaxed), 1);
    }

    #[test]
    fn recording_taps_the_output() {
        let s = shared();
        tone_patch(&mut s.engine());
        let (mut r, _, mut rec) = render_with(s.clone());
        s.recording.store(true, Relaxed);
        let mut out = vec![0.0f32; 512 * 2];
        r.fill(&mut out, 2);
        let mut taken = Vec::new();
        while let Ok(v) = rec.pop() {
            taken.push(v);
        }
        assert_eq!(taken, out, "the recording is exactly what was played");
    }

    #[test]
    fn wav_header_is_right() {
        let w = wav_f32_stereo(&[0.5, -0.5, 0.25, -0.25], 48_000);
        assert_eq!(&w[0..4], b"RIFF");
        assert_eq!(u32::from_le_bytes(w[4..8].try_into().unwrap()), 36 + 16);
        assert_eq!(u16::from_le_bytes(w[20..22].try_into().unwrap()), 3);
        assert_eq!(u32::from_le_bytes(w[24..28].try_into().unwrap()), 48_000);
        assert_eq!(f32::from_le_bytes(w[44..48].try_into().unwrap()), 0.5);
        assert_eq!(w.len(), 44 + 16);
    }
}
