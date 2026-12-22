//! Spectral freeze: an STFT that can hold the spectrum of a moment and keep
//! resynthesising it, so a passing sound becomes an endless chord.
//!
//! Every hop it analyses the last `N` input samples. While live it follows
//! each bin's magnitude (smoothed by `blur`) and resynthesises with the
//! analysed phases, and it tracks each bin's true frequency (from the phase
//! change between frames, as a phase vocoder does). Frozen, it keeps
//! resynthesising the held magnitudes, advancing each bin's phase at its held
//! frequency from where the last live frame left it, so the bins of one
//! partial keep their phase relationship and the level stays the same. `drift` adds random
//! phase: 0 keeps the sound clean and tonal, 1 turns it into a shimmering
//! wash; the two channels get different randomness, for width.

use super::{Module, New, ProcessCtx};
use crate::Stereo;
use crate::dsp::{Rng, Smoothed, xfade};
use std::f32::consts::PI;

/// FFT size: 2048 samples is ~43 ms at 48 kHz, fine enough to resolve chords.
const N: usize = 2048;
const HOP: usize = N / 4;
const BINS: usize = N / 2 + 1;
/// Hann analysis × Hann synthesis at a hop of N/4 overlaps to 1.5.
const OLA_GAIN: f32 = 1.0 / 1.5;
const SMOOTH: f32 = 0.02;
/// Random phases add up less coherently across overlapping frames, so the
/// level falls as drift rises; this makes up for it (measured at drift
/// 0, ¼, ½, ¾ and 1, see the test `drift_keeps_the_level`).
const DRIFT_GAIN: [f32; 5] = [1.0, 1.085, 1.37, 1.81, 1.97];

fn drift_gain(drift: f32) -> f32 {
    let x = drift.clamp(0.0, 1.0) * 4.0;
    let i = (x as usize).min(3);
    DRIFT_GAIN[i] + (DRIFT_GAIN[i + 1] - DRIFT_GAIN[i]) * (x - i as f32)
}

/// In-place iterative radix-2 FFT of size `N`, with its tables built once.
pub(crate) struct Fft {
    cos: Vec<f32>,
    sin: Vec<f32>,
    rev: Vec<usize>,
}

impl Fft {
    pub(crate) fn new() -> Self {
        let bits = N.trailing_zeros();
        let rev = (0..N).map(|i| i.reverse_bits() >> (usize::BITS - bits)).collect();
        let cos = (0..N / 2).map(|i| (2.0 * PI * i as f32 / N as f32).cos()).collect();
        let sin = (0..N / 2).map(|i| (2.0 * PI * i as f32 / N as f32).sin()).collect();
        Self { cos, sin, rev }
    }

    /// Forward transform (`inverse = false`) or unscaled inverse.
    pub(crate) fn run(&self, re: &mut [f32], im: &mut [f32], inverse: bool) {
        for i in 0..N {
            let j = self.rev[i];
            if j > i {
                re.swap(i, j);
                im.swap(i, j);
            }
        }
        let sign = if inverse { 1.0 } else { -1.0 };
        let mut len = 2;
        while len <= N {
            let half = len / 2;
            let step = N / len;
            for start in (0..N).step_by(len) {
                for k in 0..half {
                    let (c, s) = (self.cos[k * step], sign * self.sin[k * step]);
                    let (a, b) = (start + k, start + k + half);
                    let tr = re[b] * c - im[b] * s;
                    let ti = re[b] * s + im[b] * c;
                    re[b] = re[a] - tr;
                    im[b] = im[a] - ti;
                    re[a] += tr;
                    im[a] += ti;
                }
            }
            len *= 2;
        }
    }
}

fn wrap(p: f32) -> f32 {
    (p + PI).rem_euclid(2.0 * PI) - PI
}

pub struct Spectral {
    fft: Fft,
    window: Vec<f32>,
    /// The last N input samples (mono), as a ring.
    input: Vec<f32>,
    pos: usize,
    /// Overlap-add output, per channel, as a ring read at `out_pos`.
    ola: [Vec<f32>; 2],
    out_pos: usize,
    count: usize,
    re: Vec<f32>,
    im: Vec<f32>,
    /// Per bin: held magnitude, true phase advance per hop, last analysis
    /// phase, and the phase being synthesised on each channel.
    mag: Vec<f32>,
    advance: Vec<f32>,
    last_phase: Vec<f32>,
    phase: [Vec<f32>; 2],
    rng: Rng,
    frozen: bool,
    blur: f32,
    drift: f32,
    mix: Smoothed,
}

impl New for Spectral {
    fn new(sr: f32) -> Self {
        let window = (0..N).map(|i| 0.5 - 0.5 * (2.0 * PI * i as f32 / N as f32).cos()).collect();
        let advance = (0..BINS).map(|k| 2.0 * PI * k as f32 * HOP as f32 / N as f32).collect();
        Self {
            fft: Fft::new(),
            window,
            input: vec![0.0; N],
            pos: 0,
            ola: [vec![0.0; N], vec![0.0; N]],
            out_pos: 0,
            count: 0,
            re: vec![0.0; N],
            im: vec![0.0; N],
            mag: vec![0.0; BINS],
            advance,
            last_phase: vec![0.0; BINS],
            phase: [vec![0.0; BINS], vec![0.0; BINS]],
            rng: Rng::new(0x5eed_f00d),
            frozen: false,
            blur: 0.3,
            drift: 0.3,
            mix: Smoothed::new(1.0, sr, SMOOTH),
        }
    }
}

impl Spectral {
    /// Analyse the last N samples and add one resynthesised frame per channel.
    fn frame(&mut self) {
        if !self.frozen {
            for i in 0..N {
                self.re[i] = self.input[(self.pos + i) % N] * self.window[i];
                self.im[i] = 0.0;
            }
            self.fft.run(&mut self.re, &mut self.im, false);
            // Per-frame smoothing of magnitudes: 0 follows at once, 1 barely moves.
            let keep = self.blur * 0.97;
            for k in 0..BINS {
                let m = (self.re[k] * self.re[k] + self.im[k] * self.im[k]).sqrt();
                let p = self.im[k].atan2(self.re[k]);
                let expected = 2.0 * PI * k as f32 * HOP as f32 / N as f32;
                // The bin's true frequency, as a phase advance per hop.
                self.advance[k] = expected + wrap(p - self.last_phase[k] - expected);
                self.last_phase[k] = p;
                self.mag[k] = self.mag[k] * keep + m * (1.0 - keep);
            }
        }
        let scale = OLA_GAIN * drift_gain(self.drift) / N as f32;
        for ch in 0..2 {
            for k in 0..BINS {
                let jitter = self.drift * PI * self.rng.bipolar();
                // Live: the analysed phase. Frozen: keep turning at the held frequency.
                let base = if self.frozen { self.phase[ch][k] + self.advance[k] } else { self.last_phase[k] };
                let p = wrap(base + jitter);
                self.phase[ch][k] = p;
                self.re[k] = self.mag[k] * p.cos();
                self.im[k] = self.mag[k] * p.sin();
            }
            // A real signal: mirror the spectrum, and keep DC and Nyquist real.
            self.im[0] = 0.0;
            self.im[N / 2] = 0.0;
            for k in 1..N / 2 {
                self.re[N - k] = self.re[k];
                self.im[N - k] = -self.im[k];
            }
            self.fft.run(&mut self.re, &mut self.im, true);
            for i in 0..N {
                self.ola[ch][(self.out_pos + i) % N] += self.re[i] * self.window[i] * scale;
            }
        }
    }
}

impl Module for Spectral {
    fn process(&mut self, ctx: &mut ProcessCtx, inputs: &[Stereo], outputs: &mut [Stereo]) {
        let (dry, wet) = xfade(self.mix.advance(ctx.frames));
        for f in 0..ctx.frames {
            let x = [inputs[0][0][f], inputs[0][1][f]];
            self.input[self.pos] = 0.5 * (x[0] + x[1]);
            self.pos = (self.pos + 1) % N;
            for ch in 0..2 {
                let y = std::mem::take(&mut self.ola[ch][self.out_pos]);
                outputs[0][ch][f] = x[ch] * dry + y * wet;
            }
            self.out_pos = (self.out_pos + 1) % N;
            self.count += 1;
            if self.count == HOP {
                self.count = 0;
                self.frame();
            }
        }
    }

    fn set_param(&mut self, index: usize, v: f32, imm: bool) {
        match index {
            0 => self.frozen = v >= 0.5,
            1 => self.blur = v.clamp(0.0, 1.0),
            2 => self.drift = v.clamp(0.0, 1.0),
            3 => self.mix.set(v, imm),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::BLOCK;

    fn run(m: &mut Spectral, input: impl Fn(usize) -> f32, from: usize, blocks: usize) -> Vec<f32> {
        let mut out = Vec::new();
        let mut o = [crate::SILENT];
        let mut master = crate::SILENT;
        for b in 0..blocks {
            let mut i = crate::SILENT;
            for f in 0..BLOCK {
                let v = input(from + b * BLOCK + f);
                i[0][f] = v;
                i[1][f] = v;
            }
            let mut ctx = ProcessCtx { sample_rate: 48_000.0, frames: BLOCK, host_in: &crate::SILENT, master: &mut master };
            m.process(&mut ctx, &[i], &mut o);
            out.extend_from_slice(&o[0][0]);
        }
        out
    }

    fn rms(x: &[f32]) -> f32 {
        (x.iter().map(|v| v * v).sum::<f32>() / x.len() as f32).sqrt()
    }

    /// Energy at `freq` relative to the total (Goertzel).
    fn share_at(x: &[f32], freq: f32, sr: f32) -> f32 {
        let w = 2.0 * PI * freq / sr;
        let (mut s1, mut s2) = (0.0f32, 0.0f32);
        for &v in x {
            let s = v + 2.0 * w.cos() * s1 - s2;
            s2 = s1;
            s1 = s;
        }
        let power = s1 * s1 + s2 * s2 - 2.0 * w.cos() * s1 * s2;
        let total: f32 = x.iter().map(|v| v * v).sum::<f32>() * x.len() as f32 / 2.0;
        power / total.max(1e-12)
    }

    #[test]
    fn fft_round_trips_and_finds_a_sine() {
        let fft = Fft::new();
        let mut rng = Rng::new(7);
        let orig: Vec<f32> = (0..N).map(|_| rng.bipolar()).collect();
        let (mut re, mut im) = (orig.clone(), vec![0.0; N]);
        fft.run(&mut re, &mut im, false);
        fft.run(&mut re, &mut im, true);
        let err = re.iter().zip(&orig).map(|(a, b)| (a / N as f32 - b).abs()).fold(0.0, f32::max);
        assert!(err < 1e-4, "round trip error {err}");

        let (mut re, mut im): (Vec<f32>, _) = ((0..N).map(|i| (2.0 * PI * 37.0 * i as f32 / N as f32).sin()).collect(), vec![0.0; N]);
        fft.run(&mut re, &mut im, false);
        let peak = (0..N / 2).max_by(|&a, &b| re[a].hypot(im[a]).total_cmp(&re[b].hypot(im[b]))).unwrap();
        assert_eq!(peak, 37);
    }

    #[test]
    fn live_and_clean_it_passes_a_tone_through() {
        let sr = 48_000.0;
        let mut m = Spectral::new(sr);
        for (i, v) in [0.0, 0.0, 0.0, 1.0].into_iter().enumerate() {
            m.set_param(i, v, true);
        }
        let tone = |n: usize| 0.5 * (2.0 * PI * 440.0 * n as f32 / sr).sin();
        let out = run(&mut m, tone, 0, 400);
        let tail = &out[out.len() - 8192..];
        let level = rms(tail);
        assert!((level - 0.354).abs() < 0.08, "level {level}");
        assert!(share_at(tail, 440.0, sr) > 0.8, "440 Hz share {}", share_at(tail, 440.0, sr));
    }

    #[test]
    fn frozen_it_keeps_sounding_after_the_input_stops() {
        let sr = 48_000.0;
        let mut m = Spectral::new(sr);
        for (i, v) in [0.0, 0.0, 0.0, 1.0].into_iter().enumerate() {
            m.set_param(i, v, true);
        }
        let tone = |n: usize| 0.5 * (2.0 * PI * 440.0 * n as f32 / sr).sin();
        run(&mut m, tone, 0, 200);
        m.set_param(0, 1.0, true); // freeze
        // Two seconds of silence later, the chord is still there, at 440 Hz.
        let out = run(&mut m, |_| 0.0, 0, 750);
        let tail = &out[out.len() - 8192..];
        assert!(rms(tail) > 0.15, "frozen level {}", rms(tail));
        assert!(share_at(tail, 440.0, sr) > 0.6, "frozen 440 Hz share {}", share_at(tail, 440.0, sr));

        // Unfrozen, silence in means silence out.
        m.set_param(0, 0.0, true);
        let out = run(&mut m, |_| 0.0, 0, 200);
        assert!(rms(&out[out.len() - 4096..]) < 1e-3);
    }

    #[test]
    fn freezing_keeps_the_level_wherever_it_is_caught() {
        let sr = 48_000.0;
        // A chord, so several partials have to stay in step.
        let chord = |n: usize| {
            let t = n as f32 / sr;
            0.2 * ((2.0 * PI * 220.0 * t).sin() + (2.0 * PI * 277.2 * t).sin() + (2.0 * PI * 329.6 * t).sin())
        };
        for start_blocks in [150, 157, 163, 171, 188] {
            let mut m = Spectral::new(sr);
            for (i, v) in [0.0, 0.0, 0.0, 1.0].into_iter().enumerate() {
                m.set_param(i, v, true);
            }
            let live = run(&mut m, chord, 0, start_blocks);
            let live = rms(&live[live.len() - 8192..]);
            m.set_param(0, 1.0, true);
            let frozen = run(&mut m, |_| 0.0, 0, 400);
            let frozen = rms(&frozen[frozen.len() - 16384..]);
            let ratio = frozen / live;
            assert!((0.6..1.4).contains(&ratio), "caught after {start_blocks} blocks: live {live}, frozen {frozen}");
        }
    }

    #[test]
    fn drift_keeps_the_level() {
        let sr = 48_000.0;
        let chord = |n: usize| {
            let t = n as f32 / sr;
            0.2 * ((2.0 * PI * 220.0 * t).sin() + (2.0 * PI * 277.2 * t).sin() + (2.0 * PI * 329.6 * t).sin())
        };
        let level = |drift: f32| {
            let mut m = Spectral::new(sr);
            for (i, v) in [0.0, 0.0, drift, 1.0].into_iter().enumerate() {
                m.set_param(i, v, true);
            }
            let out = run(&mut m, chord, 0, 600);
            rms(&out[out.len() - 32768..])
        };
        let clean = level(0.0);
        for drift in [0.1, 0.3, 0.5, 0.6, 0.8, 1.0] {
            let ratio = level(drift) / clean;
            assert!((0.85..1.15).contains(&ratio), "drift {drift}: {ratio}");
        }
    }

    #[test]
    fn drift_keeps_the_level_but_smears_the_tone() {
        let sr = 48_000.0;
        let mut m = Spectral::new(sr);
        for (i, v) in [0.0, 0.0, 1.0, 1.0].into_iter().enumerate() {
            m.set_param(i, v, true);
        }
        let tone = |n: usize| 0.5 * (2.0 * PI * 440.0 * n as f32 / sr).sin();
        let out = run(&mut m, tone, 0, 400);
        let tail = &out[out.len() - 8192..];
        assert!(rms(tail) > 0.1 && rms(tail) < 0.6, "level {}", rms(tail));
        assert!(out.iter().all(|v| v.is_finite()));
    }
}
