//! Shimmer: a feedback delay with a pitch shifter in the loop, so every echo
//! comes back shifted again (an octave up by default: the "cathedral" sound).

use super::{Module, New, ProcessCtx};
use crate::Stereo;
use crate::dsp::{Smoothed, one_pole_coef, read_linear, xfade};
use std::f32::consts::PI;

const SMOOTH: f32 = 0.015;
const MAX_DELAY_SECONDS: f32 = 2.5;
const WINDOW_SECONDS: f32 = 0.08;
const HIGHPASS_HZ: f32 = 100.0;

/// Delay-line pitch shifter: two read heads sweep through a short window at
/// the shifted rate, each faded in and out so their jumps back are inaudible.
struct PitchShifter {
    buf: [Vec<f32>; 2],
    write: usize,
    window: f32,
    phase: f32,
}

impl PitchShifter {
    fn new(sr: f32) -> Self {
        let window = (sr * WINDOW_SECONDS).max(64.0);
        let len = window as usize * 2 + 8;
        Self { buf: [vec![0.0; len], vec![0.0; len]], write: 0, window, phase: 0.0 }
    }

    /// Push one stereo frame in, get one shifted frame out.
    #[inline]
    fn process(&mut self, x: [f32; 2], ratio: f32) -> [f32; 2] {
        let len = self.buf[0].len();
        for (ch, v) in x.iter().enumerate() {
            self.buf[ch][self.write] = *v;
        }
        let pa = self.phase;
        let pb = (pa + 0.5) % 1.0;
        // sin² windows half a cycle apart always sum to 1.
        let wa = (PI * pa).sin().powi(2);
        let wb = 1.0 - wa;
        let mut out = [0.0; 2];
        for (ch, o) in out.iter_mut().enumerate() {
            let at = |p: f32| self.write as f64 + len as f64 - 1.0 - (p * self.window) as f64;
            *o = read_linear(&self.buf[ch], at(pa)) * wa + read_linear(&self.buf[ch], at(pb)) * wb;
        }
        // The delay shrinks when shifting up (heads read faster than the writer) and grows when shifting down.
        self.phase = (self.phase + (1.0 - ratio) / self.window).rem_euclid(1.0);
        self.write = (self.write + 1) % len;
        out
    }
}

pub struct Shimmer {
    sr: f32,
    buf: [Vec<f32>; 2],
    write: usize,
    shifter: PitchShifter,
    shift: Smoothed,
    time: Smoothed,
    feedback: Smoothed,
    tone: Smoothed,
    mix: Smoothed,
    lp: [f32; 2],
    hp: [f32; 2],
}

impl New for Shimmer {
    fn new(sr: f32) -> Self {
        let len = (sr * MAX_DELAY_SECONDS) as usize + 2;
        Self {
            sr,
            buf: [vec![0.0; len], vec![0.0; len]],
            write: 0,
            shifter: PitchShifter::new(sr),
            shift: Smoothed::new(12.0, sr, SMOOTH),
            time: Smoothed::new(0.35, sr, 0.08),
            feedback: Smoothed::new(0.6, sr, SMOOTH),
            tone: Smoothed::new(6000.0, sr, SMOOTH),
            mix: Smoothed::new(0.4, sr, SMOOTH),
            lp: [0.0; 2],
            hp: [0.0; 2],
        }
    }
}

impl Module for Shimmer {
    fn process(&mut self, ctx: &mut ProcessCtx, inputs: &[Stereo], outputs: &mut [Stereo]) {
        let len = self.buf[0].len();
        let ratio = 2f32.powf(self.shift.advance(ctx.frames) / 12.0);
        let g_lp = one_pole_coef(self.tone.advance(ctx.frames), self.sr);
        let g_hp = one_pole_coef(HIGHPASS_HZ, self.sr);
        let (dry, wet) = xfade(self.mix.advance(ctx.frames));
        for f in 0..ctx.frames {
            let d = (self.time.next() * self.sr).clamp(1.0, (len - 2) as f32) as f64;
            let fb = self.feedback.next();
            let read = self.write as f64 + len as f64 - d;
            let echo = [read_linear(&self.buf[0], read), read_linear(&self.buf[1], read)];
            let shifted = self.shifter.process(echo, ratio);
            for ch in 0..2 {
                // Darken and thin out what goes round again, so repeated shifts don't pile up.
                self.lp[ch] += (shifted[ch] - self.lp[ch]) * g_lp;
                self.hp[ch] += (self.lp[ch] - self.hp[ch]) * g_hp;
                let back = self.lp[ch] - self.hp[ch];
                let x = inputs[0][ch][f];
                self.buf[ch][self.write] = x + back * fb;
                outputs[0][ch][f] = x * dry + echo[ch] * wet;
            }
            self.write = (self.write + 1) % len;
        }
    }

    fn set_param(&mut self, index: usize, v: f32, imm: bool) {
        match index {
            0 => self.shift.set(v, imm),
            1 => self.time.set(v, imm),
            2 => self.feedback.set(v, imm),
            3 => self.tone.set(v, imm),
            4 => self.mix.set(v, imm),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{BLOCK, SILENT};

    fn crossings_per_second(v: &[f32], sr: f32) -> f32 {
        v.windows(2).filter(|w| w[0] < 0.0 && w[1] >= 0.0).count() as f32 / (v.len() as f32 / sr)
    }

    #[test]
    fn pitch_shifter_doubles_the_frequency() {
        let sr = 48_000.0;
        let mut ps = PitchShifter::new(sr);
        let mut out = Vec::new();
        for i in 0..48_000 {
            let x = (i as f32 * 300.0 / sr * std::f32::consts::TAU).sin();
            out.push(ps.process([x, x], 2.0)[0]);
        }
        let f = crossings_per_second(&out[9_600..], sr);
        assert!((560.0..=640.0).contains(&f), "shifted to {f} Hz");
    }

    #[test]
    fn each_echo_climbs() {
        let sr = 48_000.0;
        let mut m = Shimmer::new(sr);
        m.set_param(0, 12.0, true);
        m.set_param(1, 0.3, true);
        m.set_param(2, 0.8, true);
        m.set_param(3, 16_000.0, true);
        m.set_param(4, 1.0, true); // wet only
        let mut master = SILENT;
        let mut out = [SILENT];
        let mut wet = Vec::new();
        let mut phase = 0.0f32;
        for block in 0..400 {
            let mut input = SILENT;
            // A 0.1 s burst of 300 Hz at the start.
            if block * BLOCK < 4_800 {
                for f in 0..BLOCK {
                    let s = (phase * std::f32::consts::TAU).sin() * 0.5;
                    phase = (phase + 300.0 / sr) % 1.0;
                    input[0][f] = s;
                    input[1][f] = s;
                }
            }
            let mut ctx = ProcessCtx { sample_rate: sr, frames: BLOCK, host_in: &SILENT, master: &mut master };
            m.process(&mut ctx, &[input], &mut out);
            wet.extend_from_slice(&out[0][0]);
        }
        assert!(wet.iter().all(|x| x.is_finite() && x.abs() < 4.0));
        // First echo around 0.3–0.4 s at the input pitch; the second, shifted once, around 0.6–0.7 s.
        let at = |a: f32, b: f32| &wet[(a * sr) as usize..(b * sr) as usize];
        let first = crossings_per_second(at(0.31, 0.39), sr);
        let second = crossings_per_second(at(0.66, 0.72), sr);
        assert!((280.0..=320.0).contains(&first), "first echo at {first} Hz");
        assert!((540.0..=660.0).contains(&second), "second echo at {second} Hz");
    }
}
