//! Modulation sources: slow control signals in -1..1. Their outputs can feed
//! audio inputs like any module, but mostly they drive parameters through
//! modulation routes (see `Engine::set_mod`).

use super::{Module, New, ProcessCtx};
use crate::Stereo;
use crate::dsp::{Rng, Smoothed};
use std::f32::consts::TAU;

const SMOOTH: f32 = 0.05;

/// Low-frequency oscillator: sine, triangle, ramp up, ramp down, square.
pub struct Lfo {
    sr: f32,
    shape: u8,
    rate: Smoothed,
    phase: f32,
}

impl New for Lfo {
    fn new(sr: f32) -> Self {
        Self { sr, shape: 0, rate: Smoothed::new(0.25, sr, SMOOTH), phase: 0.0 }
    }
}

impl Module for Lfo {
    fn process(&mut self, ctx: &mut ProcessCtx, _inputs: &[Stereo], outputs: &mut [Stereo]) {
        let out = &mut outputs[0];
        for f in 0..ctx.frames {
            let t = self.phase;
            let y = match self.shape {
                0 => (t * TAU).sin(),
                1 => 1.0 - 4.0 * (t - 0.5).abs(),
                2 => 2.0 * t - 1.0,
                3 => 1.0 - 2.0 * t,
                _ => {
                    if t < 0.5 {
                        1.0
                    } else {
                        -1.0
                    }
                }
            };
            out[0][f] = y;
            out[1][f] = y;
            self.phase += self.rate.next() / self.sr;
            if self.phase >= 1.0 {
                self.phase -= 1.0;
            }
        }
    }

    fn set_param(&mut self, index: usize, v: f32, imm: bool) {
        match index {
            0 => self.shape = v.round().clamp(0.0, 4.0) as u8,
            1 => self.rate.set(v, imm),
            _ => {}
        }
    }
}

/// Random values at a steady rate: stepped (sample and hold) at smooth 0,
/// gliding from one value to the next as smooth goes towards 1.
pub struct Random {
    sr: f32,
    rate: Smoothed,
    smooth: f32,
    phase: f32,
    target: f32,
    value: f32,
    rng: Rng,
}

impl New for Random {
    fn new(sr: f32) -> Self {
        let mut rng = Rng::new(0x5eed_1234);
        let first = rng.bipolar();
        Self { sr, rate: Smoothed::new(1.0, sr, SMOOTH), smooth: 0.5, phase: 0.0, target: first, value: first, rng }
    }
}

impl Module for Random {
    fn process(&mut self, ctx: &mut ProcessCtx, _inputs: &[Stereo], outputs: &mut [Stereo]) {
        let rate = self.rate.advance(ctx.frames).max(1e-3);
        // Glide time as a share of one step, so `smooth` means the same at any rate.
        let tau = self.smooth * 0.35 / rate;
        let k = if tau < 1e-4 { 1.0 } else { 1.0 - (-1.0 / (tau * self.sr)).exp() };
        let out = &mut outputs[0];
        for f in 0..ctx.frames {
            self.phase += rate / self.sr;
            if self.phase >= 1.0 {
                self.phase -= 1.0;
                self.target = self.rng.bipolar();
            }
            self.value += (self.target - self.value) * k;
            out[0][f] = self.value;
            out[1][f] = self.value;
        }
    }

    fn set_param(&mut self, index: usize, v: f32, imm: bool) {
        match index {
            0 => self.rate.set(v, imm),
            1 => self.smooth = v.clamp(0.0, 1.0),
            _ => {}
        }
    }
}
