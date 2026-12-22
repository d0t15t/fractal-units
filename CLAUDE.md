# CLAUDE.md

Fractal Units is a modular audio patcher (granular/feedback, with a preset morph surface). The UI is Vite + TypeScript with no framework. The audio engine is Rust compiled to WebAssembly, running in one AudioWorklet. The original Web Audio engine is kept for comparison (`?engine=webaudio`).

## Commands

- `npm run dev`: builds the WASM engine (`predev`), then the dev server on 5173
- `npm run build`: engine build, then `tsc`, then `vite build`
- `npm run build:engine`: rebuild only `src/engine/wasm/fractal_units_engine.wasm` (gitignored); reload the page after
- `npm run test:engine`: `cargo test` for the Rust crate in `engine/`

Rust was installed with rustup's `--no-modify-path`, so a shell may need `export PATH="$HOME/.cargo/bin:$PATH"` before cargo or the npm engine scripts work.

In dev, `window.app` exposes `{ patch, engine }` for console debugging (e.g. attach an AnalyserNode to `app.engine.node` to measure output).

## Architecture rules

- `src/model/` is plain, JSON-serialisable data and must not import from `engine/` or `ui/`. `Patch` is the single source of truth and emits `PatchEvent`s.
- The UI (`src/ui/`) changes audio state only through `Patch` methods. Engines (`src/engine/`, implementing `AudioEngine` in `types.ts`) only listen to patch events.
- Adding a module means:
  1. a `ModuleSpec` in `src/model/specs.ts`
  2. an entry in `MODULES` in `engine/src/modules/mod.rs` with the same type name and the same param names **in the same order**
  3. optionally, a factory in `src/engine/factories.ts` for the Web Audio engine

  `WasmEngine.checkRegistry` compares specs.ts with the engine's `engine_describe` JSON at startup and refuses to start if they disagree.
- The wire format is by index: the host sends type indices and param indices from the Rust registry order. Node handles are chosen by the main thread (`protocol.ts`).
- The Rust `Engine` is host-agnostic. Keep browser specifics (mic, file decoding) on the JS side; the worklet host (`worklets/wasm-host.ts`) only copies blocks in and out and applies commands.
- WASM memory can grow on any call that allocates. Call the export first, then take `memory.buffer`, and rebuild typed-array views when the buffer changes.
- Example patches are data in `src/model/examples.ts` (modules by key, cables, labelled presets as overrides of the base params). `loadExample` warns in the console about unknown modules or param names. To check an example, load it on the dev server and measure each preset with an AnalyserNode on `app.engine.node`. Listening alone isn't possible from here.
- Feedback loops without a delay module resonate at multiples of sampleRate/128, so their pitch depends on the sample rate (44.1 and 48 kHz are both common). Design such patches with a wide enough filter band (low Q) to work at any rate. Once a loop saturates it runs at the ±16 ceiling, so keep the output volume after it low.
- Feedback: in the Rust engine a backward edge reads the previous 128-frame block. Module outputs are clamped to ±16 and NaN is zeroed, and the master bus has a DC blocker and a limiter. Don't remove these without another guard against runaway loops.
- Real-time code (`Module::process`, the worklet's `process()`): no allocation, no locking. Graph rebuilds currently allocate on the audio thread when topology changes; that's a known Phase 2 gap.
