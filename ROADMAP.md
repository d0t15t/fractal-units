# Roadmap

Planning lives in [GitHub issues](https://github.com/d0t15t/fractal-units/issues): one issue per feature, labelled by area (`area: …`) and size (`size: S/M/L`). Scheduled work is grouped into milestones; everything else is in the idea pool (label `idea`).

## Next

### [v0.4 New sounds](https://github.com/d0t15t/fractal-units/milestone/3)
A wider sound palette.
- #11 Comb and resonator bank: makes any noise or feedback sing in a key
- #12 Wavefolder and saturation: grit and harmonics
- #13 Shimmer: a delay whose echoes climb in pitch
- #14 Envelope follower: one sound's loudness moves another's parameters

## Done

- [v0.2 Movement](https://github.com/d0t15t/fractal-units/milestone/1): #1 LFO and random modulation · #2 morph recording · #3 cursor physics
- [v0.3 Play and share](https://github.com/d0t15t/fractal-units/milestone/2): #4 MIDI learn · #5 patch links · #6 WAV recording

## Idea pool

| Area | Issues |
|---|---|
| Morph | #7 several surfaces · #8 preset gravity · #9 multi-touch |
| Modules | #10 spectral freeze |
| Performance | #15 scenes |
| Sharing | #16 patch gallery · #17 embed mode |
| Visual | #18 cable scopes · #19 grain visualiser · #20 level meters |
| Editor | #21 undo and redo · #22 save Looper audio |
| Engine | #23 allocation-free graph rebuilds |
| Platform | #24 Mac app (Tauri) · #25 CLAP/VST3 plugin · #26 collaborative patching |

## Phases

1. **Browser prototype** (done): TypeScript patcher on Web Audio.
2. **Rust engine in WebAssembly** (done, with #23 still open): the whole graph in one AudioWorklet.
3. **Mac app** (#24): the same engine natively through CoreAudio.

Commit messages that say `Closes #N` close the issue when they land on `main`.
