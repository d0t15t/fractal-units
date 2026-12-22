//! Modulation sources: control signals in -1..1 (the follower: 0..1). Their outputs can feed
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

/// Envelope follower: how loud the input is, as a 0..1 control signal, so
/// one sound can move another's parameters (a voice opening a filter, say).
pub struct Follower {
    sr: f32,
    attack: f32,
    release: f32,
    gain: Smoothed,
    env: f32,
}

impl New for Follower {
    fn new(sr: f32) -> Self {
        Self { sr, attack: 0.01, release: 0.2, gain: Smoothed::new(4.0, sr, SMOOTH), env: 0.0 }
    }
}

impl Module for Follower {
    fn process(&mut self, ctx: &mut ProcessCtx, inputs: &[Stereo], outputs: &mut [Stereo]) {
        let up = 1.0 - (-1.0 / (self.attack.max(1e-4) * self.sr)).exp();
        let down = 1.0 - (-1.0 / (self.release.max(1e-3) * self.sr)).exp();
        let gain = self.gain.advance(ctx.frames);
        let out = &mut outputs[0];
        for f in 0..ctx.frames {
            let level = inputs[0][0][f].abs().max(inputs[0][1][f].abs());
            let k = if level > self.env { up } else { down };
            self.env += (level - self.env) * k;
            let y = (self.env * gain).min(1.0);
            out[0][f] = y;
            out[1][f] = y;
        }
    }

    fn set_param(&mut self, index: usize, v: f32, imm: bool) {
        match index {
            0 => self.attack = v / 1000.0,
            1 => self.release = v / 1000.0,
            2 => self.gain.set(v, imm),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{BLOCK, SILENT};

    #[test]
    fn follower_rises_with_sound_and_falls_after() {
        let sr = 48_000.0;
        let mut m = Follower::new(sr);
        m.set_param(0, 5.0, true); // attack, ms
        m.set_param(1, 100.0, true); // release, ms
        m.set_param(2, 4.0, true);
        let mut master = SILENT;
        let mut out = [SILENT];
        let mut levels = Vec::new();
        for block in 0..200 {
            let mut input = SILENT;
            if block < 100 {
                for f in 0..BLOCK {
                    let s = ((block * BLOCK + f) as f32 * 440.0 / sr * std::f32::consts::TAU).sin() * 0.2;
                    input[0][f] = s;
                    input[1][f] = s;
                }
            }
            let mut ctx = ProcessCtx { sample_rate: sr, frames: BLOCK, host_in: &SILENT, master: &mut master };
            m.process(&mut ctx, &[input], &mut out);
            levels.push(out[0][0][BLOCK - 1]);
        }
        assert!(levels.iter().all(|v| (0.0..=1.0).contains(v)));
        // 0.2 peak × gain 4 ≈ 0.8 while the tone plays (a little less: the envelope ripples).
        assert!((0.55..=0.85).contains(&levels[90]), "while playing {}", levels[90]);
        // 0.27 s of silence with a 100 ms release leaves e^-2.7 of the level: about 0.05.
        assert!(levels[199] < 0.07, "after release {}", levels[199]);
        assert!(levels[110] > levels[150] && levels[150] > levels[199], "it should fall smoothly");
    }
}
