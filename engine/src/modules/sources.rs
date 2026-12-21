use super::{CMD_PLAY, CMD_RESTART, Module, New, ProcessCtx};
use crate::dsp::{Smoothed, poly_blep};
use crate::{SILENT, Stereo};
use std::f32::consts::TAU;

const SMOOTH: f32 = 0.015;

/// Band-limited oscillator: sine, triangle, saw, square.
pub struct Tone {
    sr: f32,
    wave: u8,
    freq: Smoothed,
    gain: Smoothed,
    phase: f32,
}

impl New for Tone {
    fn new(sr: f32) -> Self {
        Self { sr, wave: 2, freq: Smoothed::new(110.0, sr, SMOOTH), gain: Smoothed::new(0.2, sr, SMOOTH), phase: 0.0 }
    }
}

impl Module for Tone {
    fn process(&mut self, ctx: &mut ProcessCtx, _inputs: &[Stereo], outputs: &mut [Stereo]) {
        let out = &mut outputs[0];
        for f in 0..ctx.frames {
            let dt = self.freq.next() / self.sr;
            let t = self.phase;
            let s = match self.wave {
                0 => (t * TAU).sin(),
                1 => 4.0 * (t - 0.5).abs() - 1.0,
                2 => 2.0 * t - 1.0 - poly_blep(t, dt),
                _ => {
                    let sq = if t < 0.5 { 1.0 } else { -1.0 };
                    sq + poly_blep(t, dt) - poly_blep((t + 0.5) % 1.0, dt)
                }
            };
            self.phase += dt;
            if self.phase >= 1.0 {
                self.phase -= 1.0;
            }
            let y = s * self.gain.next();
            out[0][f] = y;
            out[1][f] = y;
        }
    }

    fn set_param(&mut self, index: usize, v: f32, imm: bool) {
        match index {
            0 => self.wave = v.round().clamp(0.0, 3.0) as u8,
            1 => self.freq.set(v, imm),
            2 => self.gain.set(v, imm),
            _ => {}
        }
    }
}

/// The host's audio input (microphone or interface).
pub struct Input {
    gain: Smoothed,
}

impl New for Input {
    fn new(sr: f32) -> Self {
        Self { gain: Smoothed::new(1.0, sr, SMOOTH) }
    }
}

impl Module for Input {
    fn process(&mut self, ctx: &mut ProcessCtx, _inputs: &[Stereo], outputs: &mut [Stereo]) {
        for f in 0..ctx.frames {
            let g = self.gain.next();
            for ch in 0..2 {
                outputs[0][ch][f] = ctx.host_in[ch][f] * g;
            }
        }
    }

    fn set_param(&mut self, index: usize, v: f32, imm: bool) {
        if index == 0 {
            self.gain.set(v, imm);
        }
    }
}

/// Loops a loaded stereo buffer at a variable rate.
pub struct Player {
    /// All left samples, then all right samples.
    data: Vec<f32>,
    frames: usize,
    ready: bool,
    playing: bool,
    pos: f64,
    rate: Smoothed,
    gain: Smoothed,
}

impl New for Player {
    fn new(sr: f32) -> Self {
        Self {
            data: Vec::new(),
            frames: 0,
            ready: false,
            playing: false,
            pos: 0.0,
            rate: Smoothed::new(1.0, sr, SMOOTH),
            gain: Smoothed::new(0.8, sr, SMOOTH),
        }
    }
}

impl Module for Player {
    fn process(&mut self, ctx: &mut ProcessCtx, _inputs: &[Stereo], outputs: &mut [Stereo]) {
        if !(self.ready && self.playing && self.frames > 1) {
            outputs[0] = SILENT;
            return;
        }
        let n = self.frames;
        let (left, right) = self.data.split_at(n);
        for f in 0..ctx.frames {
            let i0 = self.pos as usize;
            let i1 = if i0 + 1 >= n { 0 } else { i0 + 1 };
            let frac = (self.pos - i0 as f64) as f32;
            let g = self.gain.next();
            outputs[0][0][f] = (left[i0] + (left[i1] - left[i0]) * frac) * g;
            outputs[0][1][f] = (right[i0] + (right[i1] - right[i0]) * frac) * g;
            self.pos += self.rate.next() as f64;
            if self.pos >= n as f64 {
                self.pos -= n as f64;
            }
        }
    }

    fn set_param(&mut self, index: usize, v: f32, imm: bool) {
        match index {
            0 => self.rate.set(v, imm),
            1 => self.gain.set(v, imm),
            _ => {}
        }
    }

    fn command(&mut self, cmd: u32, arg: f32) {
        match cmd {
            CMD_PLAY => self.playing = arg >= 0.5,
            CMD_RESTART => self.pos = 0.0,
            _ => {}
        }
    }

    fn buffer_mut(&mut self, frames: usize) -> Option<&mut [f32]> {
        self.ready = false;
        self.frames = frames;
        self.data.clear();
        self.data.resize(frames * 2, 0.0);
        Some(&mut self.data)
    }

    fn buffer_commit(&mut self) {
        self.ready = self.frames > 1;
        self.pos = 0.0;
        self.playing = true;
    }
}
