//! Live granulator: records its input into a circular buffer and plays
//! overlapping Hann-windowed grains read from behind the write head.

use super::{Module, New, ProcessCtx};
use crate::Stereo;
use crate::dsp::{Rng, pan, read_linear, xfade};
use std::f32::consts::TAU;

const BUFFER_SECONDS: f32 = 12.0;
const MAX_GRAINS: usize = 96;
/// Grains that ended since the last telemetry report, kept for the UI.
const MAX_ENDED: usize = 48;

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
    /// `(seconds behind the write head, pan)` of grains that ended since the last report.
    ended: [(f32, f32); MAX_ENDED],
    ended_n: usize,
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
            ended: [(0.0, 0.0); MAX_ENDED],
            ended_n: 0,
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
                    if self.ended_n < MAX_ENDED {
                        let behind = (self.write as f64 - g.pos).rem_euclid(blen as f64) as f32 / self.sr;
                        self.ended[self.ended_n] = (behind, pan_of(g));
                        self.ended_n += 1;
                    }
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

    /// `[live count, per live grain: seconds behind the write head, progress 0..1, pan 0..1,
    ///   ended count, per grain that ended since the last report: seconds behind, pan]`.
    /// Short, sparse grains often live and die between two reports; the ended
    /// list lets the UI show them anyway.
    fn telemetry(&mut self, out: &mut [f32]) -> usize {
        let blen = self.buf.len() as f64;
        let room = out.len().saturating_sub(2 + 2 * MAX_ENDED);
        let mut n = 1;
        for g in self.grains.iter().filter(|g| g.active) {
            if n + 3 > room {
                break;
            }
            out[n] = (self.write as f64 - g.pos).rem_euclid(blen) as f32 / self.sr;
            out[n + 1] = g.age as f32 / g.len.max(1) as f32;
            out[n + 2] = pan_of(g);
            n += 3;
        }
        out[0] = ((n - 1) / 3) as f32;
        out[n] = self.ended_n as f32;
        n += 1;
        for &(behind, pan) in &self.ended[..self.ended_n] {
            out[n] = behind;
            out[n + 1] = pan;
            n += 2;
        }
        self.ended_n = 0;
        n
    }
}

/// Undoes [`pan`]: 0 is left, 1 is right.
fn pan_of(g: &Grain) -> f32 {
    g.gr.atan2(g.gl) / std::f32::consts::FRAC_PI_2
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{BLOCK, SILENT};

    #[test]
    fn reports_live_grains() {
        let sr = 48_000.0;
        let mut g = Granulator::new(sr);
        g.set_param(SIZE, 200.0, true);
        g.set_param(DENSITY, 50.0, true);
        g.set_param(POSITION, 0.5, true);
        g.set_param(SPREAD, 0.0, true);
        let mut out = [SILENT];
        let mut master = SILENT;
        for _ in 0..200 {
            let mut ctx = ProcessCtx { sample_rate: sr, frames: BLOCK, host_in: &SILENT, master: &mut master };
            g.process(&mut ctx, &[SILENT], &mut out);
        }
        let mut t = [0.0f32; 512];
        let n = g.telemetry(&mut t);
        let count = t[0] as usize;
        let ended = t[1 + 3 * count] as usize;
        assert_eq!(n, 2 + 3 * count + 2 * ended);
        // 0.53 s at 50 grains/s spawns about 26; minus the ~10 still playing, about 16 have ended.
        assert!((8..=26).contains(&ended), "{ended} ended");
        assert_eq!(g.telemetry(&mut t), 2 + 3 * t[0] as usize, "a report clears the ended list");
        // 50 grains/s of 0.2 s each: about 10 alive at once.
        assert!((4..=20).contains(&count), "{count} grains");
        for k in 0..count {
            let (behind, progress, pan) = (t[1 + 3 * k], t[2 + 3 * k], t[3 + 3 * k]);
            // Each grain starts 0.5 s back and falls further behind as it plays (at rate 1 it keeps pace).
            assert!((0.49..=0.51).contains(&behind), "behind {behind}");
            assert!((0.0..=1.0).contains(&progress) && (0.0..=1.0).contains(&pan));
        }
    }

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
