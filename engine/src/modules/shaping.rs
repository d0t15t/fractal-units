//! Waveshaping: drive into a blend of soft saturation and a sine wavefolder.

use super::{Module, New, ProcessCtx};
use crate::Stereo;
use crate::dsp::{Smoothed, one_pole_coef, xfade};
use std::f32::consts::FRAC_PI_2;

const SMOOTH: f32 = 0.015;

/// `fold` 0 is tanh saturation, 1 is a sine folder: past full scale the wave
/// folds back on itself, adding bright harmonics that move with the drive.
#[inline]
fn shape(x: f32, fold: f32) -> f32 {
    let sat = x.tanh();
    let folded = (x * FRAC_PI_2).sin();
    sat + (folded - sat) * fold
}

pub struct Fold {
    sr: f32,
    drive: Smoothed,
    fold: Smoothed,
    tone: Smoothed,
    mix: Smoothed,
    prev: [f32; 2],
    lp: [f32; 2],
}

impl New for Fold {
    fn new(sr: f32) -> Self {
        Self {
            sr,
            drive: Smoothed::new(2.0, sr, SMOOTH),
            fold: Smoothed::new(0.5, sr, SMOOTH),
            tone: Smoothed::new(12_000.0, sr, SMOOTH),
            mix: Smoothed::new(1.0, sr, SMOOTH),
            prev: [0.0; 2],
            lp: [0.0; 2],
        }
    }
}

impl Module for Fold {
    fn process(&mut self, ctx: &mut ProcessCtx, inputs: &[Stereo], outputs: &mut [Stereo]) {
        let g = one_pole_coef(self.tone.advance(ctx.frames), self.sr);
        let (dry, wet) = xfade(self.mix.advance(ctx.frames));
        for f in 0..ctx.frames {
            let drive = self.drive.next();
            let fold = self.fold.next();
            for ch in 0..2 {
                let x = inputs[0][ch][f];
                // Crude 2× oversampling: shape the midpoint too and average,
                // which tames the worst of the folding's aliasing.
                let mid = 0.5 * (x + self.prev[ch]);
                self.prev[ch] = x;
                let y = 0.5 * (shape(mid * drive, fold) + shape(x * drive, fold));
                self.lp[ch] += (y - self.lp[ch]) * g;
                outputs[0][ch][f] = x * dry + self.lp[ch] * wet;
            }
        }
    }

    fn set_param(&mut self, index: usize, v: f32, imm: bool) {
        match index {
            0 => self.drive.set(v, imm),
            1 => self.fold.set(v.clamp(0.0, 1.0), imm),
            2 => self.tone.set(v, imm),
            3 => self.mix.set(v, imm),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{BLOCK, SILENT};

    /// Feed a sine through and return the output, after a settling period.
    fn run(fold_amount: f32, drive: f32) -> Vec<f32> {
        let sr = 48_000.0;
        let mut m = Fold::new(sr);
        m.set_param(0, drive, true);
        m.set_param(1, fold_amount, true);
        m.set_param(2, 20_000.0, true);
        let mut master = SILENT;
        let mut out = [SILENT];
        let mut phase = 0.0f32;
        let mut kept = Vec::new();
        for block in 0..40 {
            let mut input = SILENT;
            for f in 0..BLOCK {
                let s = (phase * std::f32::consts::TAU).sin() * 0.8;
                phase = (phase + 375.0 / sr) % 1.0;
                input[0][f] = s;
                input[1][f] = s;
            }
            let mut ctx = ProcessCtx { sample_rate: sr, frames: BLOCK, host_in: &SILENT, master: &mut master };
            m.process(&mut ctx, &[input], &mut out);
            if block >= 20 {
                kept.extend_from_slice(&out[0][0]);
            }
        }
        kept
    }

    /// Zero crossings per second: a folded wave crosses zero many more times.
    fn crossings(v: &[f32]) -> usize {
        v.windows(2).filter(|w| w[0] < 0.0 && w[1] >= 0.0).count()
    }

    #[test]
    fn saturation_stays_bounded_and_folding_adds_crossings() {
        let sat = run(0.0, 8.0);
        assert!(sat.iter().all(|x| x.abs() <= 1.0));
        let folded = run(1.0, 8.0);
        assert!(folded.iter().all(|x| x.abs() <= 1.0));
        // 20 blocks of a 375 Hz sine: 20 cycles. Saturation keeps them; folding multiplies them.
        assert_eq!(crossings(&sat), 20);
        assert!(crossings(&folded) > 60, "folded crossings {}", crossings(&folded));
    }
}
