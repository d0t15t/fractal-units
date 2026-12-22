# Fractal Units

**Try it: https://d0t15t.github.io/fractal-units/** (desktop Chrome, Edge or Firefox; turn your volume down first)

A modular instrument for granular and feedback sound, in the spirit of classic
live-electronics tools: wire modules together on a canvas, then play the whole
patch from a 2D **morph surface** that blends between saved presets.

The audio engine is written in Rust and runs in the browser as WebAssembly,
inside a single AudioWorklet. The original Web Audio engine is still there for
comparison: add `?engine=webaudio` to the URL.

## Setup

Needs Node and Rust with the WebAssembly target:

```sh
rustup target add wasm32-unknown-unknown
npm install
npm run dev          # builds the engine, then serves http://localhost:5173
```

| Command | What it does |
|---|---|
| `npm run dev` | build the WASM engine, start Vite |
| `npm run build` | build the engine, type-check, production build into `dist/` |
| `npm run build:engine` | only rebuild the WASM engine (then reload the page) |
| `npm run test:engine` | run the Rust tests |

## Modules

| Source | Process | Utility |
|---|---|---|
| Tone, Live Input, Looper (audio file) | Granulator, Feedback Delay, Filter, Ring Mod | Mixer (4→1), Output |

The master bus has a DC blocker and a limiter. Any cable can form a feedback
loop: in the Rust engine a backward edge reads the previous 128-frame block, so
loops don't need a delay module in them.

## Examples

The **examples…** menu loads a patch that shows off one idea, with notes in the
sidebar and labelled presets on the morph surface:

| Example | Shows |
|---|---|
| Starter | the basic chain: tone → filter → granulator → delay |
| Grain cloud | the granulator alone turning a plain wave into texture |
| Dub sweep | morphing filter and delay time together; tape-style echo glides |
| Ring-mod bells | harmonic vs inharmonic ring modulation, and tremolo at low rates |
| Feedback howl | a self-sustaining loop with no delay module (Rust engine only) |
| Two voices, four corners | two chains into the mixer, blended from four corner presets |
| Live granular | granulating the microphone, including freeze (use headphones) |

Examples are plain data in `src/model/examples.ts`.

## Layout

```
src/model/     patch document, module specs, param maths: plain data, no audio
src/ui/        patch canvas and morph surface: edits the patch only
src/engine/    engines that follow patch events
  wasmEngine.ts      main-thread side of the Rust engine (mic, file decoding)
  worklets/wasm-host.ts  runs the WASM engine on the audio thread
  webAudioEngine.ts  the original Web Audio engine
engine/        the Rust crate: graph, modules, C ABI for the worklet
```

The UI never touches audio. It changes the `Patch`, and the engine follows its
events. The Rust crate is host-agnostic: the same `Engine` can be driven
natively later (Phase 3).

## Roadmap

1. Browser prototype ✓
2. **Rust engine via WASM**: in progress (engine runs; next: move it off the main-thread allocator path, sample-accurate params)
3. Mac app: Tauri + the same Rust engine on CoreAudio via `cpal`
4. Later: MIDI/OSC, automation timeline, modulation sources (LFOs into params),
   more modules (spectral freeze, convolution, filter bank), recording, plugin hosting
