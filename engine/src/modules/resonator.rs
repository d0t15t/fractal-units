//! A bank of four tuned comb filters: whatever goes in rings at a root note
//! and a chord built on it. Noise, grains and feedback all come out pitched.

use super::{Module, New, ProcessCtx};
use crate::Stereo;
use crate::dsp::{Smoothed, read_linear, xfade};

const SMOOTH: f32 = 0.03;
const VOICES: usize = 4;
const LOWEST_HZ: f32 = 20.0;

/// Semitones above the root for each voice, per chord (matches the spec's options).
const CHORDS: [[f32; VOICES]; 7] = [
    [0.0, 12.0, 24.0, 36.0], // octaves
    [0.0, 7.0, 12.0, 19.0],  // fifths
    [0.0, 4.0, 7.0, 12.0],   // major
    [0.0, 3.0, 7.0, 12.0],   // minor
    [0.0, 5.0, 7.0, 12.0],   // sus4
    [0.0, 4.0, 7.0, 10.0],   // dominant 7th
    [0.0, 1.0, 2.0, 3.0],    // cluster
];

/// The right channel is tuned a few cents up, for width.
const RIGHT_DETUNE: f32 = 1.003;

pub struct Resonator {
    sr: f32,
    lines: [[Vec<f32>; 2]; VOICES],
    write: usize,
    lp: [[f32; 2]; VOICES],
    root: Smoothed,
    chord: usize,
    decay: Smoothed,
    bright: Smoothed,
    mix: Smoothed,
}

impl New for Resonator {
    fn new(sr: f32) -> Self {
        let len = (sr / LOWEST_HZ) as usize + 4;
        Self {
            sr,
            lines: std::array::from_fn(|_| [vec![0.0; len], vec![0.0; len]]),
            write: 0,
            lp: [[0.0; 2]; VOICES],
            root: Smoothed::new(110.0, sr, SMOOTH),
            chord: 2,
            decay: Smoothed::new(1.5, sr, SMOOTH),
            bright: Smoothed::new(0.5, sr, SMOOTH),
            mix: Smoothed::new(0.8, sr, SMOOTH),
        }
    }
}

impl Module for Resonator {
    fn process(&mut self, ctx: &mut ProcessCtx, inputs: &[Stereo], outputs: &mut [Stereo]) {
        let root = self.root.advance(ctx.frames);
        let decay = self.decay.advance(ctx.frames).max(0.01);
        // Loop damping: a one-pole lowpass in each comb; 1 means no damping.
        let damp = 0.15 + 0.85 * self.bright.advance(ctx.frames).clamp(0.0, 1.0);
        let (dry, wet) = xfade(self.mix.advance(ctx.frames));
        let len = self.lines[0][0].len();
        let max_delay = (len - 3) as f32;

        // Per voice and channel: delay in samples, loop gain for the decay time,
        // and an input scale that keeps broadband input at about the same level.
        let mut delay = [[0.0f32; 2]; VOICES];
        let mut gain = [[0.0f32; 2]; VOICES];
        let mut scale = [[0.0f32; 2]; VOICES];
        let semis = CHORDS[self.chord];
        for v in 0..VOICES {
            for ch in 0..2 {
                let hz = root * 2f32.powf(semis[v] / 12.0) * if ch == 1 { RIGHT_DETUNE } else { 1.0 };
                let d = (self.sr / hz).clamp(2.0, max_delay);
                // -60 dB after `decay` seconds.
                let g = 10f32.powf(-3.0 * d / (self.sr * decay)).min(0.9995);
                delay[v][ch] = d;
                gain[v][ch] = g;
                scale[v][ch] = (1.0 - g * g).sqrt() * 0.5;
            }
        }

        for f in 0..ctx.frames {
            for ch in 0..2 {
                let x = inputs[0][ch][f];
                let mut sum = 0.0;
                for v in 0..VOICES {
                    let line = &mut self.lines[v][ch];
                    let read = self.write as f64 + len as f64 - delay[v][ch] as f64;
                    let y = read_linear(line, read);
                    let lp = &mut self.lp[v][ch];
                    *lp += (y - *lp) * damp;
                    line[self.write] = x * scale[v][ch] + *lp * gain[v][ch];
                    sum += y;
                }
                outputs[0][ch][f] = x * dry + sum * wet;
            }
            self.write = (self.write + 1) % len;
        }
    }

    fn set_param(&mut self, index: usize, v: f32, imm: bool) {
        match index {
            0 => self.root.set(v, imm),
            1 => self.chord = (v.round().max(0.0) as usize).min(CHORDS.len() - 1),
            2 => self.decay.set(v, imm),
            3 => self.bright.set(v, imm),
            4 => self.mix.set(v, imm),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dsp::Rng;
    use crate::{BLOCK, SILENT};

    /// Feed white noise for a while, then silence; return (output while fed, output afterwards).
    fn ring(decay: f32) -> (Vec<f32>, Vec<f32>) {
        let sr = 48_000.0;
        let mut m = Resonator::new(sr);
        m.set_param(0, 375.0, true); // 128 samples: an exact block
        m.set_param(1, 0.0, true); // octaves
        m.set_param(2, decay, true);
        m.set_param(3, 1.0, true);
        m.set_param(4, 1.0, true); // wet only
        let mut rng = Rng::new(7);
        let mut master = SILENT;
        let mut out = [SILENT];
        let (mut fed, mut after) = (Vec::new(), Vec::new());
        for block in 0..200 {
            let mut input = SILENT;
            if block < 100 {
                for f in 0..BLOCK {
                    let n = rng.bipolar() * 0.3;
                    input[0][f] = n;
                    input[1][f] = n;
                }
            }
            let mut ctx = ProcessCtx { sample_rate: sr, frames: BLOCK, host_in: &SILENT, master: &mut master };
            m.process(&mut ctx, &[input], &mut out);
            if (50..100).contains(&block) {
                fed.extend_from_slice(&out[0][0]);
            } else if block >= 100 {
                after.extend_from_slice(&out[0][0]);
            }
        }
        (fed, after)
    }

    fn rms(v: &[f32]) -> f32 {
        (v.iter().map(|x| x * x).sum::<f32>() / v.len() as f32).sqrt()
    }

    #[test]
    fn noise_comes_out_pitched_at_the_root() {
        let (fed, _) = ring(2.0);
        assert!(fed.iter().all(|x| x.is_finite() && x.abs() < 16.0));
        // A signal that rings at 375 Hz correlates with itself one period (128 samples) later.
        let n = fed.len() - 128;
        let corr: f32 = (0..n).map(|i| fed[i] * fed[i + 128]).sum::<f32>() / (n as f32 * rms(&fed).powi(2));
        assert!(corr > 0.6, "period correlation {corr}");
        // 100 samples is a period of none of the voices (128, 64, 32, 16 samples).
        let off: f32 = (0..n).map(|i| fed[i] * fed[i + 100]).sum::<f32>() / (n as f32 * rms(&fed).powi(2));
        assert!(off < corr - 0.3, "correlation at a non-period lag {off} should be much lower");
    }

    #[test]
    fn longer_decay_rings_longer() {
        let (_, short) = ring(0.2);
        let (_, long) = ring(3.0);
        // 0.2 s after the input stops: the short one has decayed by 60 dB, the long one by 4.
        let tail = |v: &[f32]| rms(&v[9_600..11_000]);
        assert!(tail(&long) > 20.0 * tail(&short).max(1e-9), "long {} short {}", tail(&long), tail(&short));
    }
}
