use super::{Module, New, ProcessCtx};
use crate::Stereo;
use crate::dsp::Smoothed;

const SMOOTH: f32 = 0.015;

/// Four inputs summed with individual gains, then a master gain.
pub struct Mixer {
    gains: [Smoothed; 4],
    master: Smoothed,
}

impl New for Mixer {
    fn new(sr: f32) -> Self {
        Self { gains: [Smoothed::new(0.8, sr, SMOOTH); 4], master: Smoothed::new(1.0, sr, SMOOTH) }
    }
}

impl Module for Mixer {
    fn process(&mut self, ctx: &mut ProcessCtx, inputs: &[Stereo], outputs: &mut [Stereo]) {
        for f in 0..ctx.frames {
            let g: [f32; 4] = std::array::from_fn(|i| self.gains[i].next());
            let m = self.master.next();
            for ch in 0..2 {
                let sum: f32 = (0..4).map(|i| inputs[i][ch][f] * g[i]).sum();
                outputs[0][ch][f] = sum * m;
            }
        }
    }

    fn set_param(&mut self, index: usize, v: f32, imm: bool) {
        match index {
            0..=3 => self.gains[index].set(v, imm),
            4 => self.master.set(v, imm),
            _ => {}
        }
    }
}

/// Sends its input to the master bus (which runs through the limiter).
pub struct Output {
    volume: Smoothed,
}

impl New for Output {
    fn new(sr: f32) -> Self {
        Self { volume: Smoothed::new(0.7, sr, SMOOTH) }
    }
}

impl Module for Output {
    fn process(&mut self, ctx: &mut ProcessCtx, inputs: &[Stereo], _outputs: &mut [Stereo]) {
        for f in 0..ctx.frames {
            let v = self.volume.next();
            for ch in 0..2 {
                ctx.master[ch][f] += inputs[0][ch][f] * v;
            }
        }
    }

    fn set_param(&mut self, index: usize, v: f32, imm: bool) {
        if index == 0 {
            self.volume.set(v, imm);
        }
    }
}
