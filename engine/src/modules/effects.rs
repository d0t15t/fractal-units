use super::{Module, New, ProcessCtx};
use crate::Stereo;
use crate::dsp::{Biquad, FilterMode, Smoothed, one_pole_coef, read_linear, xfade};
use std::f32::consts::TAU;

const SMOOTH: f32 = 0.015;
const MAX_DELAY_SECONDS: f32 = 4.0;

/// Stereo feedback delay with a lowpass in the loop.
pub struct Delay {
    sr: f32,
    buf: [Vec<f32>; 2],
    write: usize,
    time: Smoothed,
    feedback: Smoothed,
    tone: Smoothed,
    mix: Smoothed,
    lp: [f32; 2],
}

impl New for Delay {
    fn new(sr: f32) -> Self {
        let len = (sr * MAX_DELAY_SECONDS) as usize + 2;
        Self {
            sr,
            buf: [vec![0.0; len], vec![0.0; len]],
            write: 0,
            // Slower smoothing on time gives a tape-like glide instead of clicks.
            time: Smoothed::new(0.3, sr, 0.08),
            feedback: Smoothed::new(0.5, sr, SMOOTH),
            tone: Smoothed::new(6000.0, sr, SMOOTH),
            mix: Smoothed::new(0.4, sr, SMOOTH),
            lp: [0.0; 2],
        }
    }
}

impl Module for Delay {
    fn process(&mut self, ctx: &mut ProcessCtx, inputs: &[Stereo], outputs: &mut [Stereo]) {
        let input = &inputs[0];
        let out = &mut outputs[0];
        let len = self.buf[0].len();
        let g = one_pole_coef(self.tone.advance(ctx.frames), self.sr);
        let (dry, wet) = xfade(self.mix.advance(ctx.frames));
        for f in 0..ctx.frames {
            let d = (self.time.next() * self.sr).clamp(1.0, (len - 2) as f32) as f64;
            let fb = self.feedback.next();
            let read = self.write as f64 + len as f64 - d;
            for ch in 0..2 {
                let y = read_linear(&self.buf[ch], read);
                self.lp[ch] += (y - self.lp[ch]) * g;
                let x = input[ch][f];
                self.buf[ch][self.write] = x + self.lp[ch] * fb;
                out[ch][f] = x * dry + self.lp[ch] * wet;
            }
            self.write = (self.write + 1) % len;
        }
    }

    fn set_param(&mut self, index: usize, v: f32, imm: bool) {
        match index {
            0 => self.time.set(v, imm),
            1 => self.feedback.set(v, imm),
            2 => self.tone.set(v, imm),
            3 => self.mix.set(v, imm),
            _ => {}
        }
    }
}

/// Resonant multimode filter.
pub struct Filter {
    sr: f32,
    mode: FilterMode,
    cutoff: Smoothed,
    q: Smoothed,
    bq: Biquad,
}

impl New for Filter {
    fn new(sr: f32) -> Self {
        Self { sr, mode: FilterMode::LowPass, cutoff: Smoothed::new(1200.0, sr, SMOOTH), q: Smoothed::new(1.0, sr, SMOOTH), bq: Biquad::default() }
    }
}

impl Module for Filter {
    fn process(&mut self, ctx: &mut ProcessCtx, inputs: &[Stereo], outputs: &mut [Stereo]) {
        let cutoff = self.cutoff.advance(ctx.frames);
        let q = self.q.advance(ctx.frames);
        self.bq.set(self.mode, cutoff, q, self.sr);
        for ch in 0..2 {
            for f in 0..ctx.frames {
                outputs[0][ch][f] = self.bq.process(ch, inputs[0][ch][f]);
            }
        }
    }

    fn set_param(&mut self, index: usize, v: f32, imm: bool) {
        match index {
            0 => self.mode = FilterMode::from_index(v),
            1 => self.cutoff.set(v, imm),
            2 => self.q.set(v, imm),
            _ => {}
        }
    }
}

/// Multiplies the input by a sine wave.
pub struct RingMod {
    sr: f32,
    freq: Smoothed,
    mix: Smoothed,
    phase: f32,
}

impl New for RingMod {
    fn new(sr: f32) -> Self {
        Self { sr, freq: Smoothed::new(220.0, sr, SMOOTH), mix: Smoothed::new(1.0, sr, SMOOTH), phase: 0.0 }
    }
}

impl Module for RingMod {
    fn process(&mut self, ctx: &mut ProcessCtx, inputs: &[Stereo], outputs: &mut [Stereo]) {
        let (dry, wet) = xfade(self.mix.advance(ctx.frames));
        for f in 0..ctx.frames {
            let m = (self.phase * TAU).sin();
            self.phase = (self.phase + self.freq.next() / self.sr) % 1.0;
            for ch in 0..2 {
                let x = inputs[0][ch][f];
                outputs[0][ch][f] = x * dry + x * m * wet;
            }
        }
    }

    fn set_param(&mut self, index: usize, v: f32, imm: bool) {
        match index {
            0 => self.freq.set(v, imm),
            1 => self.mix.set(v, imm),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{BLOCK, SILENT};

    #[test]
    fn delay_echoes_an_impulse_on_time() {
        let sr = 48_000.0;
        let mut d = Delay::new(sr);
        d.set_param(0, 0.01, true); // 480 samples
        d.set_param(1, 0.0, true);
        d.set_param(2, 16_000.0, true);
        d.set_param(3, 1.0, true); // wet only
        let mut master = SILENT;
        let mut out = [SILENT];
        let mut peak = (0usize, 0.0f32);
        for block in 0..6 {
            let mut input = SILENT;
            if block == 0 {
                input[0][0] = 1.0;
            }
            let mut ctx = ProcessCtx { sample_rate: sr, frames: BLOCK, host_in: &SILENT, master: &mut master };
            d.process(&mut ctx, &[input], &mut out);
            for f in 0..BLOCK {
                if out[0][0][f].abs() > peak.1 {
                    peak = (block * BLOCK + f, out[0][0][f].abs());
                }
            }
        }
        assert!((480..=483).contains(&peak.0), "echo at {}", peak.0);
    }
}
