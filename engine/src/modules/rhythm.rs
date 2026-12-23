//! Rhythm: a clock, a step sequencer, an envelope and synthesized drums.
//!
//! Timing travels between modules as ordinary signals on cables: a gate is
//! "on" above 0.5, and a module acts on its rising edge. So a Clock drives any
//! number of Sequencers, a Sequencer's gate strikes a Drum or opens an
//! Envelope, and any of them can also feed a modulation route.

use super::{Module, New, ProcessCtx};
use crate::Stereo;
use crate::dsp::{Biquad, FilterMode, Rng, Smoothed};
use std::f32::consts::TAU;

const ON: f32 = 0.5;

/// Rising edges of a gate signal.
#[derive(Default)]
struct Edge {
    high: bool,
}

impl Edge {
    #[inline]
    fn rose(&mut self, x: f32) -> bool {
        let high = x > ON;
        let rose = high && !self.high;
        self.high = high;
        rose
    }
}

// ── Clock ──────────────────────────────────────────────────────────────

/// Ticks per beat for each division (1/4, 1/8, 1/16, 1/32).
const DIVISIONS: [f32; 4] = [1.0, 2.0, 4.0, 8.0];
/// A bar is four beats.
const BEATS_PER_BAR: u32 = 4;

/// A pulse on every tick (`clock`) and on the first tick of every bar
/// (`bar`). Each pulse lasts half a tick; swing delays every second tick.
pub struct Clock {
    sr: f32,
    bpm: Smoothed,
    division: usize,
    swing: f32,
    /// Position within a pair of ticks, in ticks (0..2).
    phase: f64,
    /// Pairs of ticks so far: the current tick is `2 × pairs`, or one more in the pair's second half.
    pairs: u32,
}

impl New for Clock {
    fn new(sr: f32) -> Self {
        Self { sr, bpm: Smoothed::new(120.0, sr, 0.05), division: 2, swing: 0.0, phase: 0.0, pairs: 0 }
    }
}

impl Module for Clock {
    fn process(&mut self, ctx: &mut ProcessCtx, _inputs: &[Stereo], outputs: &mut [Stereo]) {
        let s = self.swing as f64;
        // The second tick of a pair starts late by `swing` of a tick, and is shorter to make room.
        let second = 1.0 + s;
        let width2 = 0.5 * (1.0 - s);
        let per_bar = BEATS_PER_BAR * DIVISIONS[self.division] as u32;
        for f in 0..ctx.frames {
            let p = self.phase;
            let (on, tick) = if p < 0.5 {
                (true, 2 * self.pairs)
            } else if p >= second && p < second + width2 {
                (true, 2 * self.pairs + 1)
            } else {
                (false, 0)
            };
            let clock = if on { 1.0 } else { 0.0 };
            let bar = if on && tick % per_bar == 0 { 1.0 } else { 0.0 };
            outputs[0][0][f] = clock;
            outputs[0][1][f] = clock;
            outputs[1][0][f] = bar;
            outputs[1][1][f] = bar;
            let tick_rate = self.bpm.next() as f64 / 60.0 * DIVISIONS[self.division] as f64;
            self.phase += tick_rate / self.sr as f64;
            if self.phase >= 2.0 {
                self.phase -= 2.0;
                self.pairs = self.pairs.wrapping_add(1);
            }
        }
    }

    fn set_param(&mut self, index: usize, v: f32, imm: bool) {
        match index {
            0 => self.bpm.set(v.clamp(20.0, 400.0), imm),
            1 => self.division = (v.round().clamp(0.0, 3.0)) as usize,
            2 => self.swing = v.clamp(0.0, 0.5),
            _ => {}
        }
    }
}

// ── Step sequencer ─────────────────────────────────────────────────────

pub const STEPS: usize = 16;
/// Params before the step values: length, mode, hits, rotate, gate.
pub const STEP_PARAMS: usize = 5;

/// Steps through up to 16 steps, one per clock pulse. Each step has a value
/// (0..1) and an on/off gate; in Euclidean mode the gates are `hits` spread
/// as evenly as possible over `length` steps, turned by `rotate`.
/// Outputs a gate on the steps that are on (lasting `gate` of the time
/// between clock pulses) and the current step's value.
pub struct Sequencer {
    length: usize,
    euclid: bool,
    hits: usize,
    rotate: usize,
    gate_len: f32,
    values: [f32; STEPS],
    gates: [f32; STEPS],
    /// The step playing, or None before the first pulse (and after a reset).
    step: Option<usize>,
    clock: Edge,
    reset: Edge,
    /// Samples since the last clock pulse, and the time between the last two.
    since: u32,
    period: u32,
    /// Samples the current gate stays on.
    gate_left: u32,
}

impl New for Sequencer {
    fn new(sr: f32) -> Self {
        Self {
            length: 16,
            euclid: false,
            hits: 4,
            rotate: 0,
            gate_len: 0.5,
            values: [0.0; STEPS],
            gates: [0.0; STEPS],
            step: None,
            clock: Edge::default(),
            reset: Edge::default(),
            since: 0,
            period: (sr * 0.125) as u32,
            gate_left: 0,
        }
    }
}

/// Whether step `i` of a Euclidean rhythm is on.
pub fn euclid_on(i: usize, length: usize, hits: usize, rotate: usize) -> bool {
    if length == 0 || hits == 0 {
        return false;
    }
    let hits = hits.min(length);
    let j = (i + length - rotate % length) % length;
    (j * hits) % length < hits
}

impl Sequencer {
    fn on(&self, i: usize) -> bool {
        if self.euclid { euclid_on(i, self.length, self.hits, self.rotate) } else { self.gates[i] >= 0.5 }
    }
}

impl Module for Sequencer {
    fn process(&mut self, ctx: &mut ProcessCtx, inputs: &[Stereo], outputs: &mut [Stereo]) {
        for f in 0..ctx.frames {
            if self.reset.rose(inputs[1][0][f]) {
                self.step = None;
            }
            self.since = self.since.saturating_add(1);
            if self.clock.rose(inputs[0][0][f]) {
                if self.since > 1 {
                    self.period = self.since;
                }
                self.since = 0;
                let next = self.step.map_or(0, |s| (s + 1) % self.length);
                self.step = Some(next);
                self.gate_left = if self.on(next) { ((self.period as f32 * self.gate_len) as u32).max(1) } else { 0 };
            }
            let gate = if self.gate_left > 0 {
                self.gate_left -= 1;
                1.0
            } else {
                0.0
            };
            let value = self.step.map_or(0.0, |s| self.values[s]);
            outputs[0][0][f] = gate;
            outputs[0][1][f] = gate;
            outputs[1][0][f] = value;
            outputs[1][1][f] = value;
        }
    }

    fn set_param(&mut self, index: usize, v: f32, _imm: bool) {
        match index {
            0 => {
                // An option index: 0 is one step.
                self.length = (v.round().max(0.0) as usize + 1).min(STEPS);
                if let Some(s) = self.step {
                    self.step = Some(s % self.length);
                }
            }
            1 => self.euclid = v >= 0.5,
            2 => self.hits = (v.round().max(0.0)) as usize,
            3 => self.rotate = (v.round().max(0.0)) as usize,
            4 => self.gate_len = v.clamp(0.01, 1.0),
            i if (STEP_PARAMS..STEP_PARAMS + STEPS).contains(&i) => self.values[i - STEP_PARAMS] = v.clamp(0.0, 1.0),
            i if (STEP_PARAMS + STEPS..STEP_PARAMS + 2 * STEPS).contains(&i) => self.gates[i - STEP_PARAMS - STEPS] = v,
            _ => {}
        }
    }

    /// `[step playing (-1 before the first pulse), length, then 1/0 for each step's gate]`.
    fn telemetry(&mut self, out: &mut [f32]) -> usize {
        if out.len() < 2 + STEPS {
            return 0;
        }
        out[0] = self.step.map_or(-1.0, |s| s as f32);
        out[1] = self.length as f32;
        for i in 0..STEPS {
            out[2 + i] = if i < self.length && self.on(i) { 1.0 } else { 0.0 };
        }
        2 + STEPS
    }
}

// ── Envelope ───────────────────────────────────────────────────────────

/// Shapes its input with an envelope started by a gate: attack, then release.
/// One-shot: the release starts as soon as the attack ends. Held: the level
/// stays up while the gate is on. Outputs the shaped sound and the envelope.
pub struct Envelope {
    sr: f32,
    attack: f32,
    release: f32,
    held: bool,
    level: f32,
    rising: bool,
    gate: Edge,
}

impl New for Envelope {
    fn new(sr: f32) -> Self {
        Self { sr, attack: 0.005, release: 0.3, held: false, level: 0.0, rising: false, gate: Edge::default() }
    }
}

impl Module for Envelope {
    fn process(&mut self, ctx: &mut ProcessCtx, inputs: &[Stereo], outputs: &mut [Stereo]) {
        let up = 1.0 / (self.attack * self.sr).max(1.0);
        // To -60 dB over the release time.
        let down = (0.001f32.ln() / (self.release * self.sr).max(1.0)).exp();
        for f in 0..ctx.frames {
            let g = inputs[1][0][f];
            if self.gate.rose(g) {
                self.rising = true;
            }
            if self.rising {
                self.level += up;
                if self.level >= 1.0 {
                    self.level = 1.0;
                    self.rising = false;
                }
            } else if !(self.held && self.gate.high) {
                self.level *= down;
                if self.level < 1e-6 {
                    self.level = 0.0;
                }
            }
            let l = self.level;
            outputs[0][0][f] = inputs[0][0][f] * l;
            outputs[0][1][f] = inputs[0][1][f] * l;
            outputs[1][0][f] = l;
            outputs[1][1][f] = l;
        }
    }

    fn set_param(&mut self, index: usize, v: f32, _imm: bool) {
        match index {
            0 => self.attack = v.clamp(0.0005, 5.0),
            1 => self.release = v.clamp(0.005, 10.0),
            2 => self.held = v >= 0.5,
            _ => {}
        }
    }
}

// ── Drums ──────────────────────────────────────────────────────────────

/// Inharmonic ratios for the metallic voice (after the classic six-square cymbal).
const METAL: [f32; 6] = [1.0, 1.4826, 1.8004, 2.5458, 2.6302, 3.8968];

/// A synthesized drum struck by a gate's rising edge: kick, snare, hi-hat,
/// clap or metal. `tune` scales its pitch, `decay` its length, `tone` its
/// brightness (the kick's click, the snare's noise, the hat's cutoff).
pub struct Drum {
    sr: f32,
    voice: u8,
    tune: f32,
    decay: f32,
    tone: f32,
    level: f32,
    trig: Edge,
    rng: Rng,
    /// Samples since the last hit (u32::MAX: silent).
    t: u32,
    amp: f32,
    noise_amp: f32,
    phase: [f32; 6],
    body: f32,
    filt: Biquad,
    filt2: Biquad,
}

impl New for Drum {
    fn new(sr: f32) -> Self {
        Self {
            sr,
            voice: 0,
            tune: 1.0,
            decay: 0.4,
            tone: 0.5,
            level: 0.8,
            trig: Edge::default(),
            rng: Rng::new(0xd2a3_51f7),
            t: u32::MAX,
            amp: 0.0,
            noise_amp: 0.0,
            phase: [0.0; 6],
            body: 0.0,
            filt: Biquad::default(),
            filt2: Biquad::default(),
        }
    }
}

impl Drum {
    fn hit(&mut self) {
        self.t = 0;
        self.amp = 1.0;
        self.noise_amp = 1.0;
        self.phase = [0.0; 6];
        self.body = 0.0;
        let (sr, tune, tone) = (self.sr, self.tune, self.tone);
        match self.voice {
            1 => self.filt.set(FilterMode::HighPass, 1200.0 + 3000.0 * tone, 0.7, sr),
            2 => {
                self.filt.set(FilterMode::HighPass, (5000.0 + 6000.0 * tone) * tune.sqrt(), 0.8, sr);
                self.filt2.set(FilterMode::BandPass, 9000.0 * tune.sqrt(), 0.6, sr);
            }
            3 => self.filt.set(FilterMode::BandPass, 1100.0 * tune, 1.5 + 2.0 * tone, sr),
            4 => {
                self.filt.set(FilterMode::BandPass, 3500.0 * tune, 0.9, sr);
                self.filt2.set(FilterMode::HighPass, 2500.0 + 4000.0 * tone, 0.7, sr);
            }
            _ => {}
        }
    }

    /// One sample of the current voice.
    fn sample(&mut self) -> f32 {
        let sr = self.sr;
        let secs = self.t as f32 / sr;
        let decay = self.decay.max(0.01);
        // Per-sample factor that falls to -60 dB over `len` seconds.
        let fall = |len: f32| (0.001f32.ln() / (len * sr)).exp();
        let y = match self.voice {
            0 => {
                // Kick: a sine sweeping down from four times its pitch, plus a click.
                let f0 = 50.0 * self.tune;
                let f = f0 * (1.0 + 3.0 * (-secs / 0.035).exp());
                self.phase[0] = (self.phase[0] + f / sr).fract();
                self.amp *= fall(decay);
                let click = if secs < 0.004 { self.rng.bipolar() * self.tone * 0.6 * (1.0 - secs / 0.004) } else { 0.0 };
                (self.phase[0] * TAU).sin() * self.amp + click
            }
            1 => {
                // Snare: two body tones and a burst of noise.
                self.phase[0] = (self.phase[0] + 185.0 * self.tune / sr).fract();
                self.phase[1] = (self.phase[1] + 330.0 * self.tune / sr).fract();
                self.amp *= fall(decay * 0.45);
                self.noise_amp *= fall(decay);
                let body = 0.6 * (self.phase[0] * TAU).sin() + 0.4 * (self.phase[1] * TAU).sin();
                let noise = self.filt.process(0, self.rng.bipolar());
                body * self.amp * (1.0 - 0.6 * self.tone) + noise * self.noise_amp * (0.5 + 0.7 * self.tone)
            }
            2 => {
                // Hi-hat: bright noise and metal, short.
                self.noise_amp *= fall(decay * 0.5);
                let metal = self.metal(4000.0 * self.tune);
                let x = 0.6 * self.rng.bipolar() + 0.4 * metal;
                self.filt2.process(0, self.filt.process(0, x)) * self.noise_amp * 1.6
            }
            3 => {
                // Clap: three quick bursts of band-passed noise, then a tail.
                let bursts = [0.0, 0.011, 0.022];
                let mut env = 0.0f32;
                for b in bursts {
                    if secs >= b {
                        env = env.max((-(secs - b) / 0.006).exp());
                    }
                }
                self.noise_amp *= fall(decay * 0.6);
                let e = if secs < 0.03 { env } else { env.max(0.5 * self.noise_amp) };
                self.filt.process(0, self.rng.bipolar()) * e * 2.2
            }
            _ => {
                // Metal: six inharmonic squares, band-passed.
                self.amp *= fall(decay);
                let m = self.metal(320.0 * self.tune);
                self.filt2.process(0, self.filt.process(0, m)) * self.amp * 1.4
            }
        };
        self.t = self.t.saturating_add(1);
        if self.t > (sr * (decay * 1.2 + 0.05)) as u32 && self.voice != 0 || self.t > (sr * (decay * 1.2 + 0.1)) as u32 {
            self.t = u32::MAX;
        }
        y
    }

    /// Six square waves at the metallic ratios above `base` Hz, summed.
    fn metal(&mut self, base: f32) -> f32 {
        let mut sum = 0.0;
        for (k, r) in METAL.iter().enumerate() {
            self.phase[k] = (self.phase[k] + base * r / self.sr).fract();
            sum += if self.phase[k] < 0.5 { 1.0 } else { -1.0 };
        }
        sum / 6.0
    }
}

impl Module for Drum {
    fn process(&mut self, ctx: &mut ProcessCtx, inputs: &[Stereo], outputs: &mut [Stereo]) {
        for f in 0..ctx.frames {
            if self.trig.rose(inputs[0][0][f]) {
                self.hit();
            }
            let y = if self.t == u32::MAX { 0.0 } else { self.sample() * self.level };
            outputs[0][0][f] = y;
            outputs[0][1][f] = y;
        }
    }

    fn set_param(&mut self, index: usize, v: f32, _imm: bool) {
        match index {
            0 => self.voice = v.round().clamp(0.0, 4.0) as u8,
            1 => self.tune = v.clamp(0.25, 4.0),
            2 => self.decay = v.clamp(0.01, 4.0),
            3 => self.tone = v.clamp(0.0, 1.0),
            4 => self.level = v.clamp(0.0, 2.0),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{BLOCK, SILENT};

    const SR: f32 = 48_000.0;

    /// Run a module for `blocks` blocks with fixed inputs; returns each output's left channel.
    fn run(m: &mut dyn Module, inputs: &[Stereo], n_out: usize, blocks: usize) -> Vec<Vec<f32>> {
        let mut outs = vec![SILENT; n_out];
        let mut master = SILENT;
        let mut seen = vec![Vec::new(); n_out];
        for _ in 0..blocks {
            let mut ctx = ProcessCtx { sample_rate: SR, frames: BLOCK, host_in: &SILENT, master: &mut master };
            m.process(&mut ctx, inputs, &mut outs);
            for (k, o) in outs.iter().enumerate() {
                seen[k].extend_from_slice(&o[0]);
            }
        }
        seen
    }

    fn rising_edges(x: &[f32]) -> Vec<usize> {
        (1..x.len()).filter(|&i| x[i] > ON && x[i - 1] <= ON).chain(if x[0] > ON { Some(0) } else { None }).collect::<std::collections::BTreeSet<_>>().into_iter().collect()
    }

    #[test]
    fn clock_ticks_at_the_tempo_and_marks_bars() {
        let mut c = Clock::new(SR);
        c.set_param(0, 120.0, true);
        c.set_param(1, 2.0, true); // 1/16: 8 ticks a second at 120 BPM
        let out = run(&mut c, &[], 2, (SR as usize * 2) / BLOCK);
        let ticks = rising_edges(&out[0]);
        assert!((15..=17).contains(&ticks.len()), "{} ticks in 2 s", ticks.len());
        let gap = ticks[2] - ticks[1];
        assert!((gap as i32 - 6000).abs() <= 2, "tick every 6000 samples, got {gap}");
        // A bar of 16 sixteenths: bar pulses 16 ticks apart, on a tick.
        let bars = rising_edges(&out[1]);
        assert!(bars.len() >= 1 && ticks.contains(&bars[0]));
        if bars.len() > 1 {
            assert_eq!(ticks.iter().filter(|&&t| t >= bars[0] && t < bars[1]).count(), 16);
        }
    }

    #[test]
    fn swing_delays_every_second_tick() {
        let mut c = Clock::new(SR);
        c.set_param(0, 120.0, true);
        c.set_param(1, 2.0, true);
        c.set_param(2, 0.25, true);
        let out = run(&mut c, &[], 2, (SR as usize) / BLOCK);
        let t = rising_edges(&out[0]);
        let (a, b) = (t[1] - t[0], t[2] - t[1]);
        assert!(a > b + 2000, "long then short gaps: {a}, {b}");
        assert!(((a + b) as i32 - 12000).abs() <= 2);
    }

    #[test]
    fn euclidean_rhythms_spread_hits_evenly() {
        let pattern = |len, hits, rot| (0..len).map(|i| if euclid_on(i, len, hits, rot) { 'x' } else { '.' }).collect::<String>();
        assert_eq!(pattern(8, 3, 0), "x..x..x.");
        assert_eq!(pattern(16, 4, 0), "x...x...x...x...");
        assert_eq!(pattern(8, 3, 1), ".x..x..x");
        assert_eq!(pattern(4, 0, 0), "....");
        assert_eq!(pattern(4, 9, 0), "xxxx");
    }

    /// A clock signal with a pulse every `every` samples.
    fn pulses(every: usize, n: usize) -> Vec<f32> {
        (0..n).map(|i| if i % every < 10 { 1.0 } else { 0.0 }).collect()
    }

    fn as_blocks(x: &[f32]) -> Vec<Stereo> {
        x.chunks(BLOCK).map(|c| {
            let mut s = SILENT;
            s[0][..c.len()].copy_from_slice(c);
            s[1][..c.len()].copy_from_slice(c);
            s
        }).collect()
    }

    #[test]
    fn sequencer_steps_on_each_pulse_and_gates_its_on_steps() {
        let mut s = Sequencer::new(SR);
        s.set_param(0, 3.0, true); // 4 steps
        s.set_param(4, 0.5, true);
        for (i, (v, g)) in [(0.1, 1.0), (0.2, 0.0), (0.3, 1.0), (0.4, 1.0)].iter().enumerate() {
            s.set_param(STEP_PARAMS + i, *v, true);
            s.set_param(STEP_PARAMS + STEPS + i, *g, true);
        }
        let clock = pulses(1000, 1000 * 8 + 500);
        let mut gate = Vec::new();
        let mut value = Vec::new();
        for b in as_blocks(&clock) {
            let o = run(&mut s, &[b, SILENT], 2, 1);
            gate.extend(o[0].clone());
            value.extend(o[1].clone());
        }
        // Value right after each pulse: steps 1..4 then again.
        let at: Vec<f32> = (0..8).map(|k| (value[k * 1000 + 5] * 10.0).round() / 10.0).collect();
        assert_eq!(at, vec![0.1, 0.2, 0.3, 0.4, 0.1, 0.2, 0.3, 0.4]);
        // Gates on steps 1, 3, 4: so 6 gates in 8 steps, each about half a step long.
        let g: Vec<usize> = rising_edges(&gate).into_iter().filter(|&i| i < 8000).collect();
        assert_eq!(g, vec![0, 2000, 3000, 4000, 6000, 7000]);
        let len = gate[2000..3000].iter().filter(|&&x| x > ON).count();
        assert!((450..=550).contains(&len), "gate of {len} samples");
    }

    #[test]
    fn reset_starts_the_pattern_again() {
        let mut s = Sequencer::new(SR);
        s.set_param(0, 3.0, true); // 4 steps
        for i in 0..4 {
            s.set_param(STEP_PARAMS + i, i as f32 / 10.0, true);
        }
        let clock = pulses(1000, 6000);
        let mut reset = vec![0.0; 6000];
        reset[2995..3005].fill(1.0); // just before the 4th pulse
        let mut value = Vec::new();
        for (c, r) in as_blocks(&clock).into_iter().zip(as_blocks(&reset)) {
            value.extend(run(&mut s, &[c, r], 2, 1)[1].clone());
        }
        assert_eq!((value[2500] * 10.0).round(), 2.0, "third step before the reset");
        assert_eq!((value[3500] * 10.0).round(), 0.0, "back to the first step");
    }

    #[test]
    fn envelope_rises_and_falls() {
        let mut e = Envelope::new(SR);
        e.set_param(0, 0.01, true);
        e.set_param(1, 0.1, true);
        let mut gate = vec![0.0; 48_00 * 2];
        gate[100..200].fill(1.0);
        let input = vec![1.0; gate.len()];
        let mut level = Vec::new();
        for (g, i) in as_blocks(&gate).into_iter().zip(as_blocks(&input)) {
            level.extend(run(&mut e, &[i, g], 2, 1)[0].clone());
        }
        let peak = level.iter().cloned().fold(0.0, f32::max);
        let at_peak = level.iter().position(|&x| x >= 0.999).unwrap();
        assert!(peak > 0.99 && (550..=600).contains(&at_peak), "peak {peak} at {at_peak}");
        assert!(level[at_peak + 4800] < 0.002, "down by -60 dB after the release time");
    }

    #[test]
    fn held_envelope_stays_up_while_the_gate_is_on() {
        let mut e = Envelope::new(SR);
        e.set_param(0, 0.001, true);
        e.set_param(1, 0.05, true);
        e.set_param(2, 1.0, true);
        let mut gate = vec![0.0; 9600];
        gate[0..4800].fill(1.0);
        let input = vec![1.0; gate.len()];
        let mut level = Vec::new();
        for (g, i) in as_blocks(&gate).into_iter().zip(as_blocks(&input)) {
            level.extend(run(&mut e, &[i, g], 2, 1)[0].clone());
        }
        assert!(level[4000] > 0.99);
        assert!(level[4800 + 2400] < 0.01);
    }

    #[test]
    fn every_drum_sounds_when_struck_and_then_stops() {
        for voice in 0..5 {
            let mut d = Drum::new(SR);
            d.set_param(0, voice as f32, true);
            d.set_param(2, 0.3, true);
            let mut trig = vec![0.0; SR as usize];
            trig[10..400].fill(1.0);
            let mut out = Vec::new();
            for b in as_blocks(&trig) {
                out.extend(run(&mut d, &[b], 1, 1)[0].clone());
            }
            let peak = |r: std::ops::Range<usize>| out[r].iter().fold(0.0f32, |m, x| m.max(x.abs()));
            let first = peak(0..4800);
            assert!(first > 0.2 && first < 2.5, "voice {voice}: peak {first}");
            assert!(peak(30_000..48_000) < 1e-3, "voice {voice} should have stopped");
            assert!(out.iter().all(|x| x.is_finite()));
        }
    }

    #[test]
    fn kick_pitch_follows_tune() {
        // Zero crossings in the kick's tail (after the sweep) give its pitch.
        let pitch = |tune: f32| {
            let mut d = Drum::new(SR);
            d.set_param(1, tune, true);
            d.set_param(2, 1.0, true);
            d.set_param(3, 0.0, true);
            let mut trig = vec![0.0; 24_000];
            trig[0..100].fill(1.0);
            let mut out = Vec::new();
            for b in as_blocks(&trig) {
                out.extend(run(&mut d, &[b], 1, 1)[0].clone());
            }
            let tail = &out[9600..19_200];
            let crossings = (1..tail.len()).filter(|&i| tail[i - 1] < 0.0 && tail[i] >= 0.0).count();
            crossings as f32 / 0.2
        };
        let (a, b) = (pitch(1.0), pitch(2.0));
        assert!((a - 50.0).abs() < 4.0, "kick at {a} Hz");
        assert!((b / a - 2.0).abs() < 0.15, "tune 2× doubles it: {a} → {b}");
    }
}
