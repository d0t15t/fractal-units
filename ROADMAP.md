# Roadmap

Planning lives in [GitHub issues](https://github.com/d0t15t/fractal-units/issues): one issue per feature, labelled by area (`area: …`) and size (`size: S/M/L`). Scheduled work is grouped into milestones; everything else is in the idea pool (label `idea`).

## Next

No milestone scheduled yet: pick one from the idea pool.

## Done

- [v0.2 Movement](https://github.com/d0t15t/fractal-units/milestone/1): #1 LFO and random modulation · #2 morph recording · #3 cursor physics
- [v0.3 Play and share](https://github.com/d0t15t/fractal-units/milestone/2): #4 MIDI learn · #5 patch links · #6 WAV recording
- [v0.4 New sounds](https://github.com/d0t15t/fractal-units/milestone/3): #11 resonator bank · #12 wavefolder · #13 shimmer · #14 envelope follower
- [v0.5 See the sound](https://github.com/d0t15t/fractal-units/milestone/4): #20 level meters · #18 cable scopes · #19 grain visualiser
- [v0.6 Solid ground](https://github.com/d0t15t/fractal-units/milestone/5): #21 undo and redo · #22 Looper audio saved with the patch · #23 allocation-free graph rebuilds
- [v0.7 Perform](https://github.com/d0t15t/fractal-units/milestone/6): #8 preset gravity · #9 multi-touch · #15 scenes
- [v0.8 Share wider](https://github.com/d0t15t/fractal-units/milestone/7): #17 embed mode · #16 patch gallery
- [v0.9 Spectral freeze](https://github.com/d0t15t/fractal-units/milestone/8): #10 spectral freeze module
- [v0.10 Several surfaces](https://github.com/d0t15t/fractal-units/milestone/9): #7 several morph surfaces
- [v0.11 Mac app](https://github.com/d0t15t/fractal-units/milestone/10): #37 Tauri app shell · #24 native engine on CoreAudio
- [v0.12 Play together](https://github.com/d0t15t/fractal-units/milestone/11): #26 collaborative patching, through a relay at fu.dyss.net
- [v0.13 Rhythm](https://github.com/d0t15t/fractal-units/milestone/12): #40 clock · #41 step sequencer · #42 envelope · #43 drum voices

Each milestone is a release, tagged `v0.<minor>.0` (v0.2 and v0.3 shipped together as `v0.3.0`; v0.13 Rhythm shipped before v0.12 Play together, which was released as `v0.14.0`); see [GitHub Releases](https://github.com/d0t15t/fractal-units/releases), where each release from v0.11 on has a Mac app `.dmg`.

## Idea pool

| Area | Issues |
|---|---|
| Platform | #25 CLAP/VST3 plugin |

## Phases

1. **Browser prototype** (done): TypeScript patcher on Web Audio.
2. **Rust engine in WebAssembly** (done): the whole graph in one AudioWorklet.
3. **Mac app** (done in v0.11): the same engine natively through CoreAudio.
4. **Playing together** (done in v0.12): several people in one patch, through a small relay.
5. **Plugin** (#25): the engine inside DAWs as a CLAP/VST3 plugin. Needs a licence decision first, since the usual Rust plugin toolkit makes VST3 builds GPLv3.
