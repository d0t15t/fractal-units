//! The module graph: nodes, connections, processing order.
//!
//! Nodes are addressed by handles the host chooses (so it can send a stream
//! of commands without waiting for replies). Every output port keeps its last
//! block, so feedback works anywhere: an edge that points backwards in the
//! processing order simply reads the previous block (a 128-frame delay).
//!
//! Modulation routes take a source output and move one parameter of another
//! node, once per block, around the value the host last set (its base value).
//! They work in the parameter's normalised 0..1 space, so the host sends each
//! route the parameter's range along with the depth.

use crate::dsp::{DcBlocker, Limiter};
use crate::modules::{self, Module, ProcessCtx, MODULES};
use crate::telemetry::{self, EXTRA_MAX, KIND_EXTRA, KIND_PORT, PORT_RECORD, PortMeter, SCOPE_LEN};
use crate::{BLOCK, SILENT, Stereo};
use std::collections::VecDeque;

/// Largest sample value any module output may carry (about +24 dBFS).
const OUTPUT_CEILING: f32 = 16.0;

/// More than any module has; sizes the per-block modulation scratch.
const MAX_PARAMS: usize = 16;

struct Node {
    module: Box<dyn Module>,
    type_index: usize,
    outputs: Vec<Stereo>,
    /// The values the host set, before modulation.
    base: Vec<f32>,
    /// One per output port, for the UI's meters and scopes.
    meters: Vec<PortMeter>,
}

/// How a parameter maps to the normalised 0..1 space sliders and modulation use.
/// Must match `toNorm` / `fromNorm` in `src/model/params.ts`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ParamRange {
    pub min: f32,
    pub max: f32,
    /// Exponential (log-scale) mapping, for frequencies and times.
    pub exp: bool,
    /// Number of discrete choices; 0 for a continuous parameter.
    pub steps: u32,
}

impl ParamRange {
    fn to_norm(&self, v: f32) -> f32 {
        let n = if self.steps > 1 {
            v / (self.steps - 1) as f32
        } else if self.exp && self.min > 0.0 {
            (v / self.min).ln() / (self.max / self.min).ln()
        } else {
            (v - self.min) / (self.max - self.min)
        };
        if n.is_finite() { n.clamp(0.0, 1.0) } else { 0.0 }
    }

    fn from_norm(&self, n: f32) -> f32 {
        let n = n.clamp(0.0, 1.0);
        if self.steps > 1 {
            (n * (self.steps - 1) as f32).round()
        } else if self.exp && self.min > 0.0 {
            self.min * (self.max / self.min).powf(n)
        } else {
            self.min + n * (self.max - self.min)
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct ModRoute {
    from: usize,
    out: usize,
    to: usize,
    param: usize,
    /// Swing in normalised units per unit of source signal (-1..1).
    depth: f32,
    range: ParamRange,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Edge {
    from: usize,
    out: usize,
    to: usize,
    inp: usize,
}

pub struct Engine {
    sample_rate: f32,
    nodes: Vec<Option<Node>>,
    edges: Vec<Edge>,
    mods: Vec<ModRoute>,
    /// Rebuilt from `edges` and `mods` by every topology change (never inside
    /// `process`), reusing their memory.
    order: Vec<usize>,
    incoming: Vec<Vec<Edge>>,
    /// Indices into `mods`, per target node.
    mods_in: Vec<Vec<usize>>,
    planner: Planner,
    /// Removed nodes wait here so `process` never frees memory; the host
    /// empties it with [`Engine::collect_garbage`] outside the render call.
    graveyard: Vec<Node>,
    scratch: Vec<Stereo>,
    dc: DcBlocker,
    limiter: Limiter,
    scope_decimation: u32,
    /// The last telemetry report (see [`crate::telemetry`]), and room for one module's extra data.
    report: Vec<f32>,
    extra: Vec<f32>,
    /// Audio from the host (microphone / interface input) for the current block.
    pub input: Stereo,
    /// The master output for the current block, after the limiter.
    pub output: Stereo,
}

impl Engine {
    pub fn new(sample_rate: f32) -> Self {
        let max_inputs = MODULES.iter().map(|m| m.inputs).max().unwrap_or(0);
        Self {
            sample_rate,
            nodes: Vec::new(),
            edges: Vec::new(),
            mods: Vec::new(),
            order: Vec::new(),
            incoming: Vec::new(),
            mods_in: Vec::new(),
            planner: Planner::default(),
            graveyard: Vec::new(),
            scratch: vec![SILENT; max_inputs],
            dc: DcBlocker::new(sample_rate),
            limiter: Limiter::new(sample_rate),
            scope_decimation: telemetry::scope_decimation(sample_rate),
            report: Vec::new(),
            extra: vec![0.0; EXTRA_MAX],
            input: SILENT,
            output: SILENT,
        }
    }

    pub fn sample_rate(&self) -> f32 {
        self.sample_rate
    }

    fn node_mut(&mut self, handle: u32) -> Option<&mut Node> {
        self.nodes.get_mut(handle as usize)?.as_mut()
    }

    pub fn add_node(&mut self, handle: u32, type_index: u32) -> bool {
        let h = handle as usize;
        let Some(module) = modules::create(type_index as usize, self.sample_rate) else { return false };
        if self.nodes.len() <= h {
            self.nodes.resize_with(h + 1, || None);
        }
        let info = &MODULES[type_index as usize];
        let outputs = vec![SILENT; info.outputs];
        let base = vec![0.0; info.params.len()];
        let meters = vec![PortMeter::default(); info.outputs];
        if let Some(old) = self.nodes[h].replace(Node { module, type_index: type_index as usize, outputs, base, meters }) {
            self.graveyard.push(old);
        }
        self.rebuild();
        true
    }

    pub fn remove_node(&mut self, handle: u32) {
        let h = handle as usize;
        if let Some(old) = self.nodes.get_mut(h).and_then(Option::take) {
            self.graveyard.push(old);
        }
        self.edges.retain(|e| e.from != h && e.to != h);
        self.mods.retain(|m| m.from != h && m.to != h);
        self.rebuild();
    }

    pub fn connect(&mut self, from: u32, out: u32, to: u32, inp: u32) -> bool {
        let e = Edge { from: from as usize, out: out as usize, to: to as usize, inp: inp as usize };
        let ok = |h: usize| self.nodes.get(h).and_then(|n| n.as_ref()).map(|n| &MODULES[n.type_index]);
        let (Some(a), Some(b)) = (ok(e.from), ok(e.to)) else { return false };
        if e.out >= a.outputs || e.inp >= b.inputs || self.edges.contains(&e) {
            return false;
        }
        self.edges.push(e);
        self.rebuild();
        true
    }

    pub fn disconnect(&mut self, from: u32, out: u32, to: u32, inp: u32) {
        let e = Edge { from: from as usize, out: out as usize, to: to as usize, inp: inp as usize };
        self.edges.retain(|x| *x != e);
        self.rebuild();
    }

    pub fn set_param(&mut self, handle: u32, index: u32, value: f32, immediate: bool) {
        if let Some(n) = self.node_mut(handle) {
            if let Some(b) = n.base.get_mut(index as usize) {
                *b = value;
            }
            // A modulated parameter is overwritten again before the next block.
            n.module.set_param(index as usize, value, immediate);
        }
    }

    /// Add a modulation route, or change the depth of an existing one.
    pub fn set_mod(&mut self, from: u32, out: u32, to: u32, param: u32, depth: f32, range: ParamRange) -> bool {
        let (from, out, to, param) = (from as usize, out as usize, to as usize, param as usize);
        let info = |h: usize| self.nodes.get(h).and_then(|n| n.as_ref()).map(|n| &MODULES[n.type_index]);
        let (Some(a), Some(b)) = (info(from), info(to)) else { return false };
        if out >= a.outputs || param >= b.params.len() || param >= MAX_PARAMS || !depth.is_finite() {
            return false;
        }
        let depth = depth.clamp(-1.0, 1.0);
        if let Some(m) = self.mods.iter_mut().find(|m| (m.from, m.out, m.to, m.param) == (from, out, to, param)) {
            m.depth = depth;
            m.range = range;
            return true;
        }
        self.mods.push(ModRoute { from, out, to, param, depth, range });
        self.rebuild();
        true
    }

    pub fn remove_mod(&mut self, from: u32, out: u32, to: u32, param: u32) {
        let key = (from as usize, out as usize, to as usize, param as usize);
        let before = self.mods.len();
        self.mods.retain(|m| (m.from, m.out, m.to, m.param) != key);
        if self.mods.len() == before {
            return;
        }
        self.rebuild();
        // Put the parameter back where the host left it.
        if let Some(n) = self.node_mut(to) {
            if let Some(&b) = n.base.get(key.3) {
                n.module.set_param(key.3, b, false);
            }
        }
    }

    pub fn command(&mut self, handle: u32, cmd: u32, arg: f32) {
        if let Some(n) = self.node_mut(handle) {
            n.module.command(cmd, arg);
        }
    }

    /// Space for `frames` frames of stereo sample data (all left, then all right)
    /// for modules that play a loaded buffer. Call [`Engine::buffer_commit`] when written.
    pub fn buffer_mut(&mut self, handle: u32, frames: usize) -> Option<&mut [f32]> {
        self.node_mut(handle)?.module.buffer_mut(frames)
    }

    pub fn buffer_commit(&mut self, handle: u32) {
        if let Some(n) = self.node_mut(handle) {
            n.module.buffer_commit();
        }
    }

    /// Drop the nodes removed since the last call. `process` never frees
    /// memory; a native host calls this off the audio thread.
    pub fn collect_garbage(&mut self) {
        self.graveyard.clear();
    }

    /// Recompute who feeds whom and the processing order. Runs on every
    /// topology change, reusing its buffers: it only allocates when the graph
    /// grows beyond anything it has held before.
    fn rebuild(&mut self) {
        let n = self.nodes.len();
        self.incoming.resize_with(n, Vec::new);
        self.incoming.iter_mut().for_each(Vec::clear);
        for e in &self.edges {
            self.incoming[e.to].push(*e);
        }
        self.mods_in.resize_with(n, Vec::new);
        self.mods_in.iter_mut().for_each(Vec::clear);
        for (k, m) in self.mods.iter().enumerate() {
            self.mods_in[m.to].push(k);
        }
        // A modulation source runs before its target where the graph allows.
        let deps = &mut self.planner.deps;
        deps.clear();
        deps.extend_from_slice(&self.edges);
        deps.extend(self.mods.iter().map(|m| Edge { from: m.from, out: m.out, to: m.to, inp: 0 }));
        let nodes = &self.nodes;
        self.planner.order(n, |i| nodes[i].is_some(), &mut self.order);
        // Room for a full report, so `telemetry` never allocates on the audio thread.
        let room: usize = self.nodes.iter().flatten().map(|nd| nd.meters.len() * PORT_RECORD + 3 + EXTRA_MAX).sum();
        self.report.reserve(room.saturating_sub(self.report.len()));
    }

    /// The report `telemetry` last built.
    pub fn last_report(&self) -> &[f32] {
        &self.report
    }

    /// Levels, scopes and module data since the last call (layout in
    /// [`crate::telemetry`]). Resets the meters' peaks.
    pub fn telemetry(&mut self) -> &[f32] {
        let Engine { nodes, report, extra, .. } = self;
        report.clear();
        for (h, node) in nodes.iter_mut().enumerate() {
            let Some(node) = node else { continue };
            for (port, meter) in node.meters.iter_mut().enumerate() {
                report.extend_from_slice(&[h as f32, KIND_PORT, (3 + SCOPE_LEN) as f32, port as f32]);
                meter.report(report);
            }
            let n = node.module.telemetry(extra).min(EXTRA_MAX);
            if n > 0 {
                report.extend_from_slice(&[h as f32, KIND_EXTRA, n as f32]);
                report.extend_from_slice(&extra[..n]);
            }
        }
        report
    }

    /// Render one block of up to [`BLOCK`] frames from `self.input` into `self.output`.
    pub fn process(&mut self, frames: usize) {
        let frames = frames.min(BLOCK);
        let mut master = SILENT;
        let Engine { nodes, order, incoming, mods, mods_in, scratch, input, sample_rate, scope_decimation, .. } = self;
        for &i in order.iter() {
            let n_in = match &nodes[i] {
                Some(n) => MODULES[n.type_index].inputs,
                None => continue,
            };
            for s in scratch[..n_in].iter_mut() {
                for ch in s.iter_mut() {
                    ch[..frames].fill(0.0);
                }
            }
            for e in &incoming[i] {
                if let Some(src) = &nodes[e.from] {
                    let buf = &src.outputs[e.out];
                    for ch in 0..2 {
                        for f in 0..frames {
                            scratch[e.inp][ch][f] += buf[ch][f];
                        }
                    }
                }
            }
            if !mods_in[i].is_empty() {
                apply_mods(nodes, mods, &mods_in[i], i, frames);
            }
            let node = nodes[i].as_mut().expect("ordered node exists");
            let mut ctx = ProcessCtx { sample_rate: *sample_rate, frames, host_in: input, master: &mut master };
            node.module.process(&mut ctx, &scratch[..n_in], &mut node.outputs);
            // Runaway feedback must not reach infinity/NaN: once it does, every
            // module downstream stays broken. Clamping keeps loops loud but alive.
            for ch in node.outputs.iter_mut().flatten() {
                for x in ch[..frames].iter_mut() {
                    *x = if x.is_finite() { x.clamp(-OUTPUT_CEILING, OUTPUT_CEILING) } else { 0.0 };
                }
            }
            for (meter, out) in node.meters.iter_mut().zip(node.outputs.iter()) {
                meter.update(out, frames, *scope_decimation);
            }
        }
        self.dc.process(&mut master, frames);
        self.limiter.process(&mut master, frames);
        self.output = master;
    }
}

/// Move node `i`'s modulated parameters for this block: each route adds
/// `depth × source` (the source's latest sample) to the base value, in
/// normalised space. No allocation: this runs on the audio thread.
fn apply_mods(nodes: &mut [Option<Node>], mods: &[ModRoute], routes: &[usize], i: usize, frames: usize) {
    let mut offset = [0.0f32; MAX_PARAMS];
    let mut range: [Option<ParamRange>; MAX_PARAMS] = [None; MAX_PARAMS];
    for &k in routes {
        let m = &mods[k];
        let Some(src) = nodes.get(m.from).and_then(|n| n.as_ref()) else { continue };
        let v = src.outputs[m.out][0][frames.saturating_sub(1)];
        offset[m.param] += m.depth * v.clamp(-1.0, 1.0);
        range[m.param] = Some(m.range);
    }
    let Some(node) = nodes[i].as_mut() else { return };
    for (p, r) in range.iter().enumerate() {
        let (Some(r), Some(&base)) = (r, node.base.get(p)) else { continue };
        node.module.set_param(p, r.from_norm(r.to_norm(base) + offset[p]), false);
    }
}

/// [`Planner::order`] with fresh scratch space, for tests.
#[cfg(test)]
fn processing_order(n: usize, alive: impl Fn(usize) -> bool, edges: &[Edge]) -> Vec<usize> {
    let mut planner = Planner::default();
    planner.deps.extend_from_slice(edges);
    let mut order = Vec::new();
    planner.order(n, alive, &mut order);
    order
}

/// Scratch space for working out the processing order, kept between rebuilds
/// so they reuse memory.
#[derive(Default)]
struct Planner {
    /// The edges to order by: audio cables plus modulation routes.
    deps: Vec<Edge>,
    indeg: Vec<usize>,
    outgoing: Vec<Vec<usize>>,
    live: Vec<usize>,
    done: Vec<bool>,
    queued: Vec<bool>,
    queue: VecDeque<usize>,
}

impl Planner {
    /// Topological order of the live nodes into `order`. Where cycles make that
    /// impossible, a cycle is broken at its least-blocked node; the edges that
    /// then point backwards read the previous block.
    fn order(&mut self, n: usize, alive: impl Fn(usize) -> bool, order: &mut Vec<usize>) {
        let Planner { deps, indeg, outgoing, live, done, queued, queue } = self;
        indeg.clear();
        indeg.resize(n, 0);
        outgoing.resize_with(n, Vec::new);
        outgoing.iter_mut().for_each(Vec::clear);
        for e in deps.iter() {
            if e.from != e.to && alive(e.from) && alive(e.to) {
                indeg[e.to] += 1;
                outgoing[e.from].push(e.to);
            }
        }
        live.clear();
        live.extend((0..n).filter(|&i| alive(i)));
        done.clear();
        done.resize(n, false);
        queued.clear();
        queued.resize(n, false);
        queue.clear();
        for &i in live.iter() {
            if indeg[i] == 0 {
                queue.push_back(i);
                queued[i] = true;
            }
        }
        order.clear();
        while order.len() < live.len() {
            let i = match queue.pop_front() {
                Some(i) => i,
                None => {
                    // Stuck in a cycle: break it at the least-blocked node.
                    let i = *live.iter().filter(|&&i| !done[i] && !queued[i]).min_by_key(|&&i| indeg[i]).expect("unvisited node");
                    queued[i] = true;
                    i
                }
            };
            done[i] = true;
            order.push(i);
            for &j in &outgoing[i] {
                indeg[j] = indeg[j].saturating_sub(1);
                if indeg[j] == 0 && !queued[j] {
                    queue.push_back(j);
                    queued[j] = true;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn edge(from: usize, to: usize) -> Edge {
        Edge { from, out: 0, to, inp: 0 }
    }

    #[test]
    fn orders_a_chain() {
        let edges = [edge(2, 1), edge(1, 0)];
        assert_eq!(processing_order(3, |_| true, &edges), vec![2, 1, 0]);
    }

    #[test]
    fn survives_a_cycle_and_visits_every_node_once() {
        let edges = [edge(0, 1), edge(1, 2), edge(2, 1), edge(2, 3)];
        let order = processing_order(4, |_| true, &edges);
        assert_eq!(order.len(), 4);
        let pos = |n| order.iter().position(|&x| x == n).unwrap();
        assert!(pos(0) < pos(1) && pos(0) < pos(2) && pos(2) < pos(3));
    }

    fn type_of(name: &str) -> u32 {
        MODULES.iter().position(|m| m.name == name).unwrap() as u32
    }

    fn energy(e: &Engine) -> f32 {
        e.output.iter().flatten().map(|x| x * x).sum()
    }

    #[test]
    fn tone_reaches_the_output() {
        let mut e = Engine::new(48_000.0);
        assert!(e.add_node(1, type_of("tone")));
        assert!(e.add_node(2, type_of("output")));
        assert!(e.connect(1, 0, 2, 0));
        e.process(BLOCK);
        e.process(BLOCK);
        assert!(energy(&e) > 0.1);

        e.disconnect(1, 0, 2, 0);
        // Let the master DC blocker's short tail die away.
        for _ in 0..50 {
            e.process(BLOCK);
        }
        assert!(energy(&e) < 1e-6);
    }

    #[test]
    fn rejects_bad_ports_and_unknown_types() {
        let mut e = Engine::new(48_000.0);
        assert!(!e.add_node(1, 999));
        e.add_node(1, type_of("tone"));
        e.add_node(2, type_of("output"));
        assert!(!e.connect(2, 0, 1, 0), "output has no outputs, tone has no inputs");
        assert!(!e.connect(1, 0, 3, 0), "node 3 doesn't exist");
    }

    #[test]
    fn feedback_without_a_delay_module_stays_bounded() {
        // tone → mixer, mixer → itself at high gain → output. Web Audio would silence this cycle.
        let mut e = Engine::new(48_000.0);
        e.add_node(1, type_of("tone"));
        e.add_node(2, type_of("mixer"));
        e.add_node(3, type_of("output"));
        e.connect(1, 0, 2, 0);
        e.connect(2, 0, 2, 1);
        e.connect(2, 0, 3, 0);
        e.set_param(2, 1, 1.5, true);
        for _ in 0..500 {
            e.process(BLOCK);
        }
        assert!(e.output.iter().flatten().all(|x| x.is_finite() && x.abs() <= 1.0));
        // A runaway loop may settle at a constant offset; the DC blocker must remove it.
        let mean = e.output[0].iter().sum::<f32>() / BLOCK as f32;
        assert!(mean.abs() < 0.05, "DC offset {mean}");
    }

    #[test]
    fn removing_a_node_drops_its_edges() {
        let mut e = Engine::new(48_000.0);
        e.add_node(1, type_of("tone"));
        e.add_node(2, type_of("output"));
        e.connect(1, 0, 2, 0);
        e.remove_node(1);
        e.process(BLOCK);
        assert!(e.edges.is_empty());
        assert_eq!(energy(&e), 0.0);
    }

    #[test]
    fn describe_lists_every_module() {
        let json = modules::describe_json();
        for m in MODULES {
            assert!(json.contains(&format!(r#""type":"{}""#, m.name)));
        }
    }

    /// Energy of each of `blocks` blocks, so a test can see the level move.
    fn block_energies(e: &mut Engine, blocks: usize) -> Vec<f32> {
        (0..blocks)
            .map(|_| {
                e.process(BLOCK);
                energy(e)
            })
            .collect()
    }

    const VOLUME: ParamRange = ParamRange { min: 0.0, max: 1.0, exp: false, steps: 0 };

    #[test]
    fn an_lfo_moves_a_parameter_and_removing_it_restores_the_base() {
        let mut e = Engine::new(48_000.0);
        e.add_node(1, type_of("tone"));
        e.add_node(2, type_of("output"));
        e.add_node(3, type_of("lfo"));
        e.connect(1, 0, 2, 0);
        e.set_param(1, 0, 0.0, true); // sine
        e.set_param(1, 1, 375.0, true); // exactly one cycle per block at 48 kHz, so block energy is steady
        e.set_param(1, 2, 0.5, true); // tone gain
        e.set_param(2, 0, 0.5, true); // output volume
        e.set_param(3, 1, 4.0, true); // lfo rate, Hz
        let steady = block_energies(&mut e, 200);
        let spread = |v: &[f32]| v.iter().cloned().fold(f32::MIN, f32::max) / v.iter().cloned().fold(f32::MAX, f32::min).max(1e-9);
        assert!(spread(&steady[100..]) < 1.5, "no modulation yet");

        assert!(e.set_mod(3, 0, 2, 0, 0.5, VOLUME));
        let moving = block_energies(&mut e, 400); // over a second: several LFO cycles
        assert!(spread(&moving[50..]) > 10.0, "the volume should swing");

        e.remove_mod(3, 0, 2, 0);
        let after = block_energies(&mut e, 200);
        assert!(spread(&after[100..]) < 1.5, "back to the base volume");
        let mean = |v: &[f32]| v.iter().sum::<f32>() / v.len() as f32;
        assert!((mean(&after[100..]) / mean(&steady[100..]) - 1.0).abs() < 0.1);
    }

    #[test]
    fn mod_routes_validate_and_update_in_place() {
        let mut e = Engine::new(48_000.0);
        e.add_node(1, type_of("lfo"));
        e.add_node(2, type_of("output"));
        assert!(!e.set_mod(1, 0, 2, 5, 0.5, VOLUME), "output has one param");
        assert!(!e.set_mod(2, 0, 1, 0, 0.5, VOLUME), "output has no outputs");
        assert!(e.set_mod(1, 0, 2, 0, 0.5, VOLUME));
        assert!(e.set_mod(1, 0, 2, 0, -0.2, VOLUME));
        assert_eq!(e.mods.len(), 1);
        assert_eq!(e.mods[0].depth, -0.2);
        e.remove_node(1);
        assert!(e.mods.is_empty());
    }

    #[test]
    fn param_ranges_round_trip() {
        let exp = ParamRange { min: 20.0, max: 18_000.0, exp: true, steps: 0 };
        assert!((exp.from_norm(exp.to_norm(1200.0)) - 1200.0).abs() < 0.5);
        assert_eq!(exp.from_norm(1.5), 18_000.0);
        let choice = ParamRange { min: 0.0, max: 3.0, exp: false, steps: 4 };
        assert_eq!(choice.from_norm(choice.to_norm(2.0) + 0.2), 3.0);
    }

    #[test]
    fn random_stays_in_range_and_moves() {
        let mut e = Engine::new(48_000.0);
        e.add_node(1, type_of("random"));
        e.set_param(1, 0, 20.0, true);
        e.set_param(1, 1, 0.0, true);
        let mut seen = Vec::new();
        for _ in 0..400 {
            // About a second: some 20 steps.
            e.process(BLOCK);
            let n = e.nodes[1].as_ref().unwrap();
            seen.push(n.outputs[0][0][BLOCK - 1]);
        }
        assert!(seen.iter().all(|v| (-1.0..=1.0).contains(v)));
        let distinct = seen.windows(2).filter(|w| w[0] != w[1]).count();
        assert!(distinct > 15, "stepped random at 20 Hz should change often, changed {distinct} times");
    }

    #[test]
    fn skips_removed_nodes() {
        let edges = [edge(0, 2)];
        assert_eq!(processing_order(3, |i| i != 1, &edges), vec![0, 2]);
    }

    /// Every module type, a chain with a feedback loop, and modulation routes.
    fn busy_engine() -> Engine {
        let mut e = Engine::new(48_000.0);
        for (h, m) in MODULES.iter().enumerate() {
            assert!(e.add_node(h as u32 + 1, type_of(m.name)));
        }
        let h = |name: &str| type_of(name) + 1;
        let chain = ["tone", "fold", "resonator", "granulator", "shimmer", "delay", "filter", "ringmod", "mixer", "output"];
        for w in chain.windows(2) {
            e.connect(h(w[0]), 0, h(w[1]), 0);
        }
        e.connect(h("delay"), 0, h("fold"), 0); // feedback
        e.set_mod(h("lfo"), 0, h("filter"), 1, 0.5, VOLUME);
        e.set_mod(h("random"), 0, h("granulator"), 4, 0.3, VOLUME);
        e.connect(h("tone"), 0, h("follower"), 0);
        e.set_mod(h("follower"), 0, h("ringmod"), 0, 0.4, VOLUME);
        e.set_param(h("tone"), 2, 0.5, true);
        e
    }

    #[test]
    fn process_never_allocates_even_after_topology_changes() {
        let mut e = busy_engine();
        for _ in 0..20 {
            e.process(BLOCK); // warm up: grains spawn, meters fill
        }
        let ((), n) = crate::alloc_count::count(|| {
            for _ in 0..400 {
                e.process(BLOCK);
            }
            e.telemetry();
        });
        assert_eq!(n, 0, "process/telemetry allocated or freed {n} times");

        // Topology changes do their work up front...
        let granulator = type_of("granulator") + 1;
        e.disconnect(type_of("tone") + 1, 0, type_of("fold") + 1, 0);
        e.remove_node(granulator);
        e.add_node(granulator, type_of("granulator"));
        e.connect(type_of("resonator") + 1, 0, granulator, 0);
        // ...so the next blocks still don't allocate, nor free the removed module.
        let ((), n) = crate::alloc_count::count(|| {
            for _ in 0..50 {
                e.process(BLOCK);
            }
            e.telemetry();
        });
        assert_eq!(n, 0, "process allocated or freed {n} times after a topology change");
        assert_eq!(e.graveyard.len(), 1);
        e.collect_garbage();
        assert!(e.graveyard.is_empty());
    }

    #[test]
    fn telemetry_reports_each_output_port() {
        let mut e = Engine::new(48_000.0);
        e.add_node(1, type_of("tone"));
        e.add_node(2, type_of("output"));
        e.add_node(3, type_of("granulator"));
        e.connect(1, 0, 2, 0);
        e.set_param(1, 2, 0.5, true); // tone gain
        for _ in 0..20 {
            e.process(BLOCK);
        }
        let r = e.telemetry().to_vec();
        let mut ports = Vec::new();
        let mut extras = Vec::new();
        let mut i = 0;
        while i < r.len() {
            let (h, kind, len) = (r[i] as u32, r[i + 1], r[i + 2] as usize);
            let payload = &r[i + 3..i + 3 + len];
            if kind == KIND_PORT {
                ports.push((h, payload[0] as u32, payload[1], payload[2]));
            } else {
                extras.push(h);
            }
            i += 3 + len;
        }
        assert_eq!(i, r.len());
        // Tone and granulator have one output each; Output has none.
        assert_eq!(ports.iter().map(|p| (p.0, p.1)).collect::<Vec<_>>(), vec![(1, 0), (3, 0)]);
        let (_, _, peak, rms) = ports[0];
        assert!(peak > 0.3 && rms > 0.1, "tone peak {peak} rms {rms}");
        assert_eq!(extras, vec![3], "only the granulator reports extra data");
        // Peaks reset after a report.
        let again = e.telemetry().to_vec();
        assert_eq!(again[4], 0.0);
    }
}
