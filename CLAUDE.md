# CLAUDE.md

Fractal Units is a modular audio patcher (granular/feedback, with a preset morph surface). The UI is Vite + TypeScript with no framework. The audio engine is Rust compiled to WebAssembly, running in one AudioWorklet. The original Web Audio engine is kept for comparison (`?engine=webaudio`).

## Commands

- `npm run dev`: builds the WASM engine (`predev`), then the dev server on 5173
- `npm run build`: engine build, then `tsc`, then `vite build`
- `npm run build:engine`: rebuild only `src/engine/wasm/fractal_units_engine.wasm` (gitignored); reload the page after
- `npm run test:engine`: `cargo test` for the Rust crate in `engine/`

Rust was installed with rustup's `--no-modify-path`, so a shell may need `export PATH="$HOME/.cargo/bin:$PATH"` before cargo or the npm engine scripts work.

In dev, `window.app` exposes `{ patch, engine }` for console debugging (e.g. attach an AnalyserNode to `app.engine.node` to measure output).

## Branches, versions and releases

- `main` is what's live: every push to it deploys to GitHub Pages.
- Each milestone is worked on in its own branch, `milestone/v<minor>-<slug>` (e.g. `milestone/v0.5-see-the-sound`), with commits that say `Closes #N` for its issues. It merges into `main` through a pull request when the milestone is done.
- Releasing a milestone: bump `version` in `package.json` and `engine/Cargo.toml` (and their lock files) to `0.<minor>.0`, merge, then tag `main` with an annotated `v0.<minor>.0` tag and push it. The start screen shows the version from `package.json`.
- Small fixes outside a milestone can go on `fix/<slug>` branches.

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
- Modulation routes (`ModRoute` in the model, `set_mod` in `graph.rs`) are applied once per block in the Rust engine, around the base value the host last set, in normalised 0..1 space. The host sends each route the target param's range; `ParamRange` in `graph.rs` must map exactly like `toNorm`/`fromNorm` in `src/model/params.ts`. The Web Audio engine ignores modulation.
- Optional patch-document fields (`mods`, `motion`, `midi`, `meta`) must stay optional so older saved patches and links still load.
- Patch links (`src/model/share.ts`) are `#p=1.<base64url deflate-raw JSON>`. Bump the `1` if the encoding changes, and keep decoding old versions.
- Morph recording playback (`src/ui/motion.ts`) and MIDI (`src/ui/midi.ts`) live in the UI and act only through `Patch` methods; their data (`motion`, `midi`) is stored in the patch. `app.motion` and `app.midi` are on `window.app` in dev; `app.midi.handle([0xB0, cc, value])` simulates a controller.
- Telemetry (meters, scopes, grains): the Rust engine meters every output port each block, and the worklet asks for a report ~30 times a second (`engine_telemetry`) and posts it to the main thread, where `Telemetry` (`src/engine/telemetry.ts`) decodes it and `src/ui/visuals.ts` draws it. The layout is defined in `engine/src/telemetry.rs` and must match `Telemetry.update`. Modules can add their own data with `Module::telemetry` (the granulator reports live and just-ended grains). `Engine::rebuild` reserves room for a full report so making one never allocates. The Web Audio engine has none (`telemetry: null`).
- Recording (`src/engine/recorder.ts`) taps `engine.output`, which every engine must expose (`AudioEngine.output`/`context`). In the Web Audio engine, Output modules send to the engine's master gain (the `bus` argument of each factory), never straight to `ctx.destination`.
- In CSS, never let a `display` rule hide the `hidden` attribute: the global `[hidden] { display: none !important }` rule handles it.
- When testing audio on the dev server, mute it first: before pressing Start, wrap `AudioNode.prototype.connect` so the engine node goes through an AnalyserNode and a zero gain to the destination.
- Real-time code (`Module::process`, the worklet's `process()`): no allocation, no locking. Graph rebuilds currently allocate on the audio thread when topology changes; that's a known Phase 2 gap.
