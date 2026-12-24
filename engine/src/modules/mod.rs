//! The module registry. The order of [`MODULES`] and of each entry's
//! `params` is the wire format: hosts address types and params by index.
//! Names must match `src/model/specs.ts`; the JS host checks this at startup
//! against [`describe_json`].

mod effects;
mod granulator;
mod modulation;
mod resonator;
pub mod rhythm;
mod shaping;
mod shimmer;
mod sources;
mod spectral;
mod utility;

use crate::Stereo;

pub struct ProcessCtx<'a> {
    pub sample_rate: f32,
    /// Frames to render this block (≤ [`crate::BLOCK`]).
    pub frames: usize,
    /// The host's audio input for this block.
    pub host_in: &'a Stereo,
    /// The master bus that output modules add into.
    pub master: &'a mut Stereo,
}

pub trait Module: Send {
    fn process(&mut self, ctx: &mut ProcessCtx, inputs: &[Stereo], outputs: &mut [Stereo]);
    fn set_param(&mut self, index: usize, value: f32, immediate: bool);
    fn command(&mut self, _cmd: u32, _arg: f32) {}
    fn buffer_mut(&mut self, _frames: usize) -> Option<&mut [f32]> {
        None
    }
    fn buffer_commit(&mut self) {}
    /// Module-specific data for the UI, written into `out`; returns how many
    /// values it wrote. Called a few dozen times a second, never allocates;
    /// it may reset what it accumulates between calls.
    fn telemetry(&mut self, _out: &mut [f32]) -> usize {
        0
    }
}

pub trait New {
    fn new(sample_rate: f32) -> Self;
}

fn make<M: Module + New + 'static>(sample_rate: f32) -> Box<dyn Module> {
    Box::new(M::new(sample_rate))
}

pub struct ModuleInfo {
    pub name: &'static str,
    pub inputs: usize,
    pub outputs: usize,
    pub params: &'static [&'static str],
    create: fn(f32) -> Box<dyn Module>,
}

pub const MODULES: &[ModuleInfo] = &[
    ModuleInfo { name: "tone", inputs: 0, outputs: 1, params: &["wave", "freq", "gain"], create: make::<sources::Tone> },
    ModuleInfo { name: "input", inputs: 0, outputs: 1, params: &["gain"], create: make::<sources::Input> },
    ModuleInfo { name: "player", inputs: 0, outputs: 1, params: &["rate", "gain"], create: make::<sources::Player> },
    ModuleInfo {
        name: "granulator",
        inputs: 1,
        outputs: 1,
        params: &["size", "density", "position", "spread", "pitch", "jitter", "width", "freeze", "mix"],
        create: make::<granulator::Granulator>,
    },
    ModuleInfo { name: "delay", inputs: 1, outputs: 1, params: &["time", "feedback", "tone", "mix"], create: make::<effects::Delay> },
    ModuleInfo { name: "filter", inputs: 1, outputs: 1, params: &["mode", "cutoff", "q"], create: make::<effects::Filter> },
    ModuleInfo { name: "ringmod", inputs: 1, outputs: 1, params: &["freq", "mix"], create: make::<effects::RingMod> },
    ModuleInfo { name: "mixer", inputs: 4, outputs: 1, params: &["g1", "g2", "g3", "g4", "master"], create: make::<utility::Mixer> },
    ModuleInfo { name: "output", inputs: 1, outputs: 0, params: &["volume"], create: make::<utility::Output> },
    ModuleInfo { name: "lfo", inputs: 0, outputs: 1, params: &["shape", "rate"], create: make::<modulation::Lfo> },
    ModuleInfo { name: "random", inputs: 0, outputs: 1, params: &["rate", "smooth"], create: make::<modulation::Random> },
    ModuleInfo {
        name: "resonator",
        inputs: 1,
        outputs: 1,
        params: &["root", "chord", "decay", "bright", "mix"],
        create: make::<resonator::Resonator>,
    },
    ModuleInfo {
        name: "shimmer",
        inputs: 1,
        outputs: 1,
        params: &["shift", "time", "feedback", "tone", "mix"],
        create: make::<shimmer::Shimmer>,
    },
    ModuleInfo {
        name: "follower",
        inputs: 1,
        outputs: 1,
        params: &["attack", "release", "gain"],
        create: make::<modulation::Follower>,
    },
    ModuleInfo { name: "fold", inputs: 1, outputs: 1, params: &["drive", "fold", "tone", "mix"], create: make::<shaping::Fold> },
    ModuleInfo {
        name: "spectral",
        inputs: 1,
        outputs: 1,
        params: &["freeze", "blur", "drift", "mix"],
        create: make::<spectral::Spectral>,
    },
    ModuleInfo { name: "clock", inputs: 0, outputs: 2, params: &["bpm", "division", "swing"], create: make::<rhythm::Clock> },
    ModuleInfo { name: "sequencer", inputs: 2, outputs: 2, params: SEQUENCER_PARAMS, create: make::<rhythm::Sequencer> },
    ModuleInfo { name: "envelope", inputs: 2, outputs: 2, params: &["attack", "release", "hold"], create: make::<rhythm::Envelope> },
    ModuleInfo { name: "drum", inputs: 1, outputs: 1, params: &["voice", "tune", "decay", "tone", "level"], create: make::<rhythm::Drum> },
];

/// The sequencer's settings, then a value and a gate for each of its 16 steps.
const SEQUENCER_PARAMS: &[&str] = &[
    "length", "mode", "hits", "rotate", "gate", //
    "v1", "v2", "v3", "v4", "v5", "v6", "v7", "v8", "v9", "v10", "v11", "v12", "v13", "v14", "v15", "v16", //
    "g1", "g2", "g3", "g4", "g5", "g6", "g7", "g8", "g9", "g10", "g11", "g12", "g13", "g14", "g15", "g16",
];

/// Player commands.
pub const CMD_PLAY: u32 = 1;
pub const CMD_RESTART: u32 = 2;

pub fn create(type_index: usize, sample_rate: f32) -> Option<Box<dyn Module>> {
    Some((MODULES.get(type_index)?.create)(sample_rate))
}

pub fn describe_json() -> String {
    let entries: Vec<String> = MODULES
        .iter()
        .map(|m| {
            let params: Vec<String> = m.params.iter().map(|p| format!("\"{p}\"")).collect();
            format!(r#"{{"type":"{}","inputs":{},"outputs":{},"params":[{}]}}"#, m.name, m.inputs, m.outputs, params.join(","))
        })
        .collect();
    format!("[{}]", entries.join(","))
}
