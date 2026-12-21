//! The module graph: nodes, connections, processing order.
//!
//! Nodes are addressed by handles the host chooses (so it can send a stream
//! of commands without waiting for replies). Every output port keeps its last
//! block, so feedback works anywhere: an edge that points backwards in the
//! processing order simply reads the previous block (a 128-frame delay).

use crate::dsp::{DcBlocker, Limiter};
use crate::modules::{self, Module, ProcessCtx, MODULES};
use crate::{BLOCK, SILENT, Stereo};
use std::collections::VecDeque;

/// Largest sample value any module output may carry (about +24 dBFS).
const OUTPUT_CEILING: f32 = 16.0;

struct Node {
    module: Box<dyn Module>,
    type_index: usize,
    outputs: Vec<Stereo>,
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
    /// Rebuilt from `edges` whenever the topology changes.
    order: Vec<usize>,
    incoming: Vec<Vec<Edge>>,
    dirty: bool,
    scratch: Vec<Stereo>,
    dc: DcBlocker,
    limiter: Limiter,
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
            order: Vec::new(),
            incoming: Vec::new(),
            dirty: false,
            scratch: vec![SILENT; max_inputs],
            dc: DcBlocker::new(sample_rate),
            limiter: Limiter::new(sample_rate),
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
        let outputs = vec![SILENT; MODULES[type_index as usize].outputs];
        self.nodes[h] = Some(Node { module, type_index: type_index as usize, outputs });
        self.dirty = true;
        true
    }

    pub fn remove_node(&mut self, handle: u32) {
        let h = handle as usize;
        if let Some(slot) = self.nodes.get_mut(h) {
            *slot = None;
        }
        self.edges.retain(|e| e.from != h && e.to != h);
        self.dirty = true;
    }

    pub fn connect(&mut self, from: u32, out: u32, to: u32, inp: u32) -> bool {
        let e = Edge { from: from as usize, out: out as usize, to: to as usize, inp: inp as usize };
        let ok = |h: usize| self.nodes.get(h).and_then(|n| n.as_ref()).map(|n| &MODULES[n.type_index]);
        let (Some(a), Some(b)) = (ok(e.from), ok(e.to)) else { return false };
        if e.out >= a.outputs || e.inp >= b.inputs || self.edges.contains(&e) {
            return false;
        }
        self.edges.push(e);
        self.dirty = true;
        true
    }

    pub fn disconnect(&mut self, from: u32, out: u32, to: u32, inp: u32) {
        let e = Edge { from: from as usize, out: out as usize, to: to as usize, inp: inp as usize };
        self.edges.retain(|x| *x != e);
        self.dirty = true;
    }

    pub fn set_param(&mut self, handle: u32, index: u32, value: f32, immediate: bool) {
        if let Some(n) = self.node_mut(handle) {
            n.module.set_param(index as usize, value, immediate);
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

    fn rebuild(&mut self) {
        let n = self.nodes.len();
        self.incoming = vec![Vec::new(); n];
        for e in &self.edges {
            self.incoming[e.to].push(*e);
        }
        self.order = processing_order(n, |i| self.nodes[i].is_some(), &self.edges);
        self.dirty = false;
    }

    /// Render one block of up to [`BLOCK`] frames from `self.input` into `self.output`.
    pub fn process(&mut self, frames: usize) {
        let frames = frames.min(BLOCK);
        if self.dirty {
            self.rebuild();
        }
        let mut master = SILENT;
        let Engine { nodes, order, incoming, scratch, input, sample_rate, .. } = self;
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
        }
        self.dc.process(&mut master, frames);
        self.limiter.process(&mut master, frames);
        self.output = master;
    }
}

/// Topological order of the live nodes. Where cycles make that impossible,
/// the node with the fewest unprocessed inputs goes next, and its backward
/// edges read the previous block.
fn processing_order(n: usize, alive: impl Fn(usize) -> bool, edges: &[Edge]) -> Vec<usize> {
    let mut indeg = vec![0usize; n];
    let mut outgoing = vec![Vec::new(); n];
    for e in edges {
        if e.from != e.to && alive(e.from) && alive(e.to) {
            indeg[e.to] += 1;
            outgoing[e.from].push(e.to);
        }
    }
    let live: Vec<usize> = (0..n).filter(|&i| alive(i)).collect();
    let mut done = vec![false; n];
    let mut queued = vec![false; n];
    let mut queue: VecDeque<usize> = VecDeque::new();
    for &i in &live {
        if indeg[i] == 0 {
            queue.push_back(i);
            queued[i] = true;
        }
    }
    let mut order = Vec::with_capacity(live.len());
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
    order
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

    #[test]
    fn skips_removed_nodes() {
        let edges = [edge(0, 2)];
        assert_eq!(processing_order(3, |i| i != 1, &edges), vec![0, 2]);
    }
}
