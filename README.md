# loam

A modular patcher for granular and feedback sound, in the spirit of classic
live-electronics tools: wire modules together on a canvas, then play the whole
patch from a 2D **morph surface** that blends between saved presets.

Phase 1 runs in the browser (TypeScript + Web Audio + AudioWorklet).

```sh
npm install
npm run dev        # http://localhost:5173
npm run build      # type-check + production build into dist/
```

## Modules

| Source | Process | Utility |
|---|---|---|
| Tone, Live Input, Looper (audio file) | Granulator, Feedback Delay, Filter, Ring Mod | Mixer (4→1), Output (with limiter) |

## Layout

```
src/model/    patch document, module specs, param maths — plain data, no audio
src/engine/   Web Audio implementation; follows patch events
src/ui/       patch canvas and morph surface; edits the patch only
```

The UI never touches audio. It changes the `Patch`, and the `Engine` follows
the patch's events. Because of that split, the engine can later be swapped for
a Rust/WASM one, or a native one in a Tauri app, without changing the UI.

## Roadmap

1. **Browser prototype** ← here
2. Own the engine: run the whole graph in one AudioWorklet backed by Rust → WASM
3. Mac app: Tauri + the same Rust engine on CoreAudio via `cpal`
4. Later: MIDI/OSC, automation timeline, modulation sources (LFOs into params),
   more modules (spectral freeze, convolution, filter bank), recording, plugin hosting
