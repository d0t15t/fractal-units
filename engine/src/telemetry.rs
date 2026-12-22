//! What the engine reports back to the UI: how loud each output port is, a
//! short waveform of it, and module-specific data (the granulator's grains).
//!
//! Meters accumulate every block; the host asks for a report a few dozen
//! times a second ([`crate::Engine::telemetry`]), which also resets the peaks.
//!
//! Report layout, all `f32`: a sequence of records, each
//! `[handle, kind, len, payload × len]`.
//! - [`KIND_PORT`]: payload `[port, peak, rms, scope × SCOPE_LEN]`, the scope
//!   oldest sample first.
//! - [`KIND_EXTRA`]: payload as the module writes it (see `Module::telemetry`).
//!
//! Must match `decodeTelemetry` in `src/engine/telemetry.ts`.

use crate::BLOCK;

pub const KIND_PORT: f32 = 0.0;
pub const KIND_EXTRA: f32 = 1.0;

/// Points in each port's waveform snapshot.
pub const SCOPE_LEN: usize = 128;
/// About how much time a scope covers, whatever the sample rate.
const SCOPE_SECONDS: f32 = 0.025;
/// Room for one module's extra data.
pub const EXTRA_MAX: usize = 512;

pub const PORT_RECORD: usize = 3 + 3 + SCOPE_LEN;

/// One output port's level since the last report, plus a decimated waveform.
#[derive(Clone)]
pub struct PortMeter {
    peak: f32,
    sum_sq: f32,
    count: u32,
    scope: [f32; SCOPE_LEN],
    pos: usize,
    skip: u32,
}

impl Default for PortMeter {
    fn default() -> Self {
        Self { peak: 0.0, sum_sq: 0.0, count: 0, scope: [0.0; SCOPE_LEN], pos: 0, skip: 0 }
    }
}

/// Keep every `n`th sample for the scope.
pub fn scope_decimation(sample_rate: f32) -> u32 {
    ((sample_rate * SCOPE_SECONDS / SCOPE_LEN as f32).round() as u32).max(1)
}

impl PortMeter {
    pub fn update(&mut self, block: &crate::Stereo, frames: usize, decimation: u32) {
        let [l, r] = block;
        for f in 0..frames.min(BLOCK) {
            let (a, b) = (l[f], r[f]);
            self.peak = self.peak.max(a.abs()).max(b.abs());
            self.sum_sq += 0.5 * (a * a + b * b);
            self.skip += 1;
            if self.skip >= decimation {
                self.skip = 0;
                self.scope[self.pos] = 0.5 * (a + b);
                self.pos = (self.pos + 1) % SCOPE_LEN;
            }
        }
        self.count += frames as u32;
    }

    /// Append `[peak, rms, scope…]` to `out` and start a new measurement.
    pub fn report(&mut self, out: &mut Vec<f32>) {
        let rms = if self.count > 0 { (self.sum_sq / self.count as f32).sqrt() } else { 0.0 };
        out.push(self.peak);
        out.push(rms);
        out.extend_from_slice(&self.scope[self.pos..]);
        out.extend_from_slice(&self.scope[..self.pos]);
        self.peak = 0.0;
        self.sum_sq = 0.0;
        self.count = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::SILENT;

    #[test]
    fn meter_reports_peak_rms_and_an_ordered_scope() {
        let mut m = PortMeter::default();
        let mut block = SILENT;
        for f in 0..BLOCK {
            let v = if f % 2 == 0 { 0.5 } else { -0.5 };
            block[0][f] = v;
            block[1][f] = v;
        }
        block[1][7] = -0.9;
        m.update(&block, BLOCK, 1);
        let mut out = Vec::new();
        m.report(&mut out);
        assert_eq!(out.len(), 2 + SCOPE_LEN);
        assert_eq!(out[0], 0.9);
        assert!((out[1] - 0.5).abs() < 0.01, "rms {}", out[1]);
        // The scope holds the block in order, oldest first.
        assert_eq!(out[2], 0.5);
        assert_eq!(out[3], -0.5);
        // A report resets the level but keeps the waveform.
        let mut again = Vec::new();
        m.report(&mut again);
        assert_eq!((again[0], again[1]), (0.0, 0.0));
        assert_eq!(again[2], 0.5);
    }

    #[test]
    fn scope_covers_about_25_ms() {
        assert_eq!(scope_decimation(48_000.0), 9);
        assert_eq!(scope_decimation(44_100.0), 9);
        assert_eq!(scope_decimation(96_000.0), 19);
    }
}
