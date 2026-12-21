//! Small DSP building blocks shared by the modules.

use std::f32::consts::{FRAC_PI_2, TAU};

/// A parameter that glides towards its target to avoid zipper noise.
#[derive(Clone, Copy, Debug)]
pub struct Smoothed {
    cur: f32,
    target: f32,
    coef: f32,
}

impl Smoothed {
    /// `time` is roughly how long a jump takes to settle, in seconds.
    pub fn new(value: f32, sample_rate: f32, time: f32) -> Self {
        Self { cur: value, target: value, coef: 1.0 - (-1.0 / (time * sample_rate)).exp() }
    }

    pub fn set(&mut self, value: f32, immediate: bool) {
        self.target = value;
        if immediate {
            self.cur = value;
        }
    }

    /// Advance one sample.
    #[inline]
    pub fn next(&mut self) -> f32 {
        self.cur += (self.target - self.cur) * self.coef;
        self.cur
    }

    /// Advance `n` samples at once, for values only read once per block.
    pub fn advance(&mut self, n: usize) -> f32 {
        let k = 1.0 - (1.0 - self.coef).powi(n as i32);
        self.cur += (self.target - self.cur) * k;
        self.cur
    }

    pub fn target(&self) -> f32 {
        self.target
    }
}

/// Equal-power crossfade gains `(dry, wet)` for a 0..1 mix.
#[inline]
pub fn xfade(mix: f32) -> (f32, f32) {
    let a = mix.clamp(0.0, 1.0) * FRAC_PI_2;
    (a.cos(), a.sin())
}

/// Equal-power pan gains `(left, right)` for a 0..1 position.
#[inline]
pub fn pan(pos: f32) -> (f32, f32) {
    xfade(pos)
}

/// Fast, deterministic random numbers (xorshift32). Fine for audio, not for crypto.
#[derive(Clone, Debug)]
pub struct Rng(u32);

impl Rng {
    pub fn new(seed: u32) -> Self {
        Self(seed.max(1))
    }

    /// Uniform in [0, 1).
    #[inline]
    pub fn next_f32(&mut self) -> f32 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.0 = x;
        (x >> 8) as f32 / (1u32 << 24) as f32
    }

    /// Uniform in [-1, 1).
    #[inline]
    pub fn bipolar(&mut self) -> f32 {
        self.next_f32() * 2.0 - 1.0
    }
}

/// PolyBLEP correction, used to band-limit the saw and square edges.
#[inline]
pub fn poly_blep(t: f32, dt: f32) -> f32 {
    if t < dt {
        let t = t / dt;
        t + t - t * t - 1.0
    } else if t > 1.0 - dt {
        let t = (t - 1.0) / dt;
        t * t + t + t + 1.0
    } else {
        0.0
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum FilterMode {
    LowPass,
    HighPass,
    BandPass,
    Notch,
}

impl FilterMode {
    pub fn from_index(i: f32) -> Self {
        match i.round() as i32 {
            1 => Self::HighPass,
            2 => Self::BandPass,
            3 => Self::Notch,
            _ => Self::LowPass,
        }
    }
}

/// Stereo RBJ biquad, transposed direct form II.
#[derive(Clone, Debug, Default)]
pub struct Biquad {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
    z1: [f32; 2],
    z2: [f32; 2],
}

impl Biquad {
    pub fn set(&mut self, mode: FilterMode, freq: f32, q: f32, sample_rate: f32) {
        let f = freq.clamp(10.0, sample_rate * 0.49);
        let w0 = TAU * f / sample_rate;
        let (s, c) = w0.sin_cos();
        let alpha = s / (2.0 * q.max(0.05));
        let (b0, b1, b2) = match mode {
            FilterMode::LowPass => ((1.0 - c) / 2.0, 1.0 - c, (1.0 - c) / 2.0),
            FilterMode::HighPass => ((1.0 + c) / 2.0, -(1.0 + c), (1.0 + c) / 2.0),
            FilterMode::BandPass => (alpha, 0.0, -alpha),
            FilterMode::Notch => (1.0, -2.0 * c, 1.0),
        };
        let a0 = 1.0 + alpha;
        self.b0 = b0 / a0;
        self.b1 = b1 / a0;
        self.b2 = b2 / a0;
        self.a1 = -2.0 * c / a0;
        self.a2 = (1.0 - alpha) / a0;
    }

    #[inline]
    pub fn process(&mut self, ch: usize, x: f32) -> f32 {
        let y = self.b0 * x + self.z1[ch];
        self.z1[ch] = self.b1 * x - self.a1 * y + self.z2[ch];
        self.z2[ch] = self.b2 * x - self.a2 * y;
        y
    }
}

/// One-pole lowpass coefficient for a cutoff frequency.
#[inline]
pub fn one_pole_coef(freq: f32, sample_rate: f32) -> f32 {
    1.0 - (-TAU * freq / sample_rate).exp()
}

/// Read a circular buffer at a fractional position, with linear interpolation.
/// `f64` positions keep sub-sample precision across buffers of several seconds.
#[inline]
pub fn read_linear(buf: &[f32], pos: f64) -> f32 {
    let len = buf.len();
    let i0 = pos as usize % len;
    let i1 = if i0 + 1 >= len { 0 } else { i0 + 1 };
    let frac = (pos - pos.floor()) as f32;
    buf[i0] + (buf[i1] - buf[i0]) * frac
}

/// Stereo DC blocker (first-order high-pass at ~10 Hz). Runaway feedback
/// can settle into a constant offset, which speakers should never get.
#[derive(Clone, Debug)]
pub struct DcBlocker {
    r: f32,
    x1: [f32; 2],
    y1: [f32; 2],
}

impl DcBlocker {
    pub fn new(sample_rate: f32) -> Self {
        Self { r: 1.0 - TAU * 10.0 / sample_rate, x1: [0.0; 2], y1: [0.0; 2] }
    }

    pub fn process(&mut self, buf: &mut crate::Stereo, frames: usize) {
        for (ch, samples) in buf.iter_mut().enumerate() {
            for x in samples[..frames].iter_mut() {
                let y = *x - self.x1[ch] + self.r * self.y1[ch];
                self.x1[ch] = *x;
                self.y1[ch] = y;
                *x = y;
            }
        }
    }
}

/// Peak limiter on the master bus: instant attack, smooth release, hard ceiling.
#[derive(Clone, Debug)]
pub struct Limiter {
    env: f32,
    release: f32,
    threshold: f32,
}

impl Limiter {
    pub fn new(sample_rate: f32) -> Self {
        Self { env: 0.0, release: (-1.0 / (0.1 * sample_rate)).exp(), threshold: 0.89 }
    }

    pub fn process(&mut self, buf: &mut crate::Stereo, frames: usize) {
        for i in 0..frames {
            let peak = buf[0][i].abs().max(buf[1][i].abs());
            self.env = if peak > self.env { peak } else { self.env * self.release + peak * (1.0 - self.release) };
            let g = if self.env > self.threshold { self.threshold / self.env } else { 1.0 };
            for ch in buf.iter_mut() {
                let y = ch[i] * g;
                ch[i] = if y.is_finite() { y.clamp(-1.0, 1.0) } else { 0.0 };
            }
        }
    }
}
