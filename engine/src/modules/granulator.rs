//! Live granulator: records its input into a circular buffer and plays
//! overlapping Hann-windowed grains read from behind the write head.

use super::{Module, New, ProcessCtx};
use crate::Stereo;
use crate::dsp::{Rng, pan, read_linear, xfade};
use std::f32::consts::TAU;

const BUFFER_SECONDS: f32 = 12.0;
const MAX_GRAINS: usize = 96;

const SIZE: usize = 0;
const DENSITY: usize = 1;
const POSITION: usize = 2;
const SPREAD: usize = 3;
const PITCH: usize = 4;
const JITTER: usize = 5;
const WIDTH: usize = 6;
const FREEZE: usize = 7;
const MIX: usize = 8;

#[derive(Clone, Copy, Default)]
struct Grain {
    active: bool,
    pos: f64,
    rate: f64,
    age: u32,
    len: u32,
    gl: f32,
    gr: f32,
}

pub struct Granulator {
    sr: f32,
    buf: Vec<f32>,
    write: usize,
    countdown: f32,
    grains: [Grain; MAX_GRAINS],
    rng: Rng,
    p: [f32; 9],
}

impl New for Granulator {
    fn new(sr: f32) -> Self {
        Self {
            sr,
            buf: vec![0.0; (sr * BUFFER_SECONDS) as usize],
            write: 0,
            countdown: 0.0,
            grains: [Grain::default(); MAX_GRAINS],
            rng: Rng::new(0x9E37_79B9),
            p: [80.0, 20.0, 0.1, 0.3, 0.0, 0.0, 0.8, 0.0, 1.0],
        }
    }
}

impl Granulator {
    fn spawn(&mut self) {
        let Some(slot) = self.grains.iter().position(|g| !g.active) else { return };
        let blen = self.buf.len() as f64;
        let semis = self.p[PITCH] + self.rng.bipolar() * self.p[JITTER];
        let rate = 2f64.powf(semis as f64 / 12.0);
        let len = ((self.p[SIZE] / 1000.0) * self.sr).max(16.0) as u32;
        // A grain reading faster than real time starts further back, so it never overtakes the write head.
        let lead = if rate > 1.0 { (rate - 1.0) * len as f64 } else { 0.0 };
        let back = ((self.p[POSITION] + self.rng.next_f32() * self.p[SPREAD]) * self.sr) as f64 + lead;
        let (gl, gr) = pan(0.5 + (self.rng.next_f32() - 0.5) * self.p[WIDTH]);
        self.grains[slot] = Grain { active: true, pos: (self.write as f64 - back).rem_euclid(blen), rate, age: 0, len, gl, gr };
    }
}

impl Module for Granulator {
    fn process(&mut self, ctx: &mut ProcessCtx, inputs: &[Stereo], outputs: &mut [Stereo]) {
        let input = &inputs[0];
        let out = &mut outputs[0];
        let density = self.p[DENSITY].max(0.01);
        let frozen = self.p[FREEZE] >= 0.5;
        let (dry, wet) = xfade(self.p[MIX]);
        // Keep loudness roughly constant as grains overlap more.
        let comp = 1.0 / (density * self.p[SIZE] / 1000.0).max(1.0).sqrt();
        let blen = self.buf.len();

        for f in 0..ctx.frames {
            if !frozen {
                self.buf[self.write] = 0.5 * (input[0][f] + input[1][f]);
                self.write = (self.write + 1) % blen;
            }

            self.countdown -= 1.0;
            if self.countdown <= 0.0 {
                self.spawn();
                self.countdown = self.sr / density * (0.5 + self.rng.next_f32());
            }

            let (mut l, mut r) = (0.0, 0.0);
            for g in self.grains.iter_mut().filter(|g| g.active) {
                let env = 0.5 - 0.5 * (TAU * g.age as f32 / g.len as f32).cos();
                let s = read_linear(&self.buf, g.pos) * env;
                l += s * g.gl;
                r += s * g.gr;
                g.pos = (g.pos + g.rate) % blen as f64;
                g.age += 1;
                if g.age >= g.len {
                    g.active = false;
                }
            }

            out[0][f] = input[0][f] * dry + l * comp * wet;
            out[1][f] = input[1][f] * dry + r * comp * wet;
        }
    }

    fn set_param(&mut self, index: usize, v: f32, _imm: bool) {
        if let Some(p) = self.p.get_mut(index) {
            *p = v;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{BLOCK, SILENT};

    #[test]
    fn granulates_a_sine_without_blowing_up() {
        let sr = 48_000.0;
        let mut g = Granulator::new(sr);
        let mut input = SILENT;
        let mut out = [SILENT];
        let mut master = SILENT;
        let mut energy = 0.0;
        let mut t = 0usize;
        for _ in 0..200 {
            for f in 0..BLOCK {
                let s = (TAU * 220.0 * t as f32 / sr).sin() * 0.5;
                input[0][f] = s;
                input[1][f] = s;
                t += 1;
            }
            let mut ctx = ProcessCtx { sample_rate: sr, frames: BLOCK, host_in: &SILENT, master: &mut master };
            g.process(&mut ctx, &[input], &mut out);
            for ch in &out[0] {
                for &x in ch {
                    assert!(x.is_finite() && x.abs() < 4.0);
                    energy += x * x;
                }
            }
        }
        assert!(energy > 1.0, "expected grains to be audible, energy {energy}");
    }
}
