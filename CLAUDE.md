# CLAUDE.md

loam is a modular audio patcher (granular/feedback, with a preset morph surface), currently a browser prototype: Vite + TypeScript + Web Audio, no UI framework.

## Commands

- `npm run dev`: dev server on 5173
- `npm run build`: `tsc` then `vite build`. Run it after changes; there are no tests yet.

## Architecture rules

- `src/model/` is plain, JSON-serialisable data and must not import from `engine/` or `ui/`. `Patch` is the single source of truth and emits `PatchEvent`s.
- The UI (`src/ui/`) changes audio state only through `Patch` methods. The engine (`src/engine/`) only listens to patch events. Keep that one-way flow: it is what lets the engine be replaced (planned: Rust → WASM, then native via Tauri).
- Adding a module takes two edits: a `ModuleSpec` in `src/model/specs.ts` (ports, params) and a factory with the same `type` in `src/engine/factories.ts`. Param `name`s must match between the two (and the worklet's `parameterDescriptors` if there is one).
- AudioWorklet processors live in `src/engine/worklets/` and are loaded with `?worker&url` imports. Inside `process()`: no allocation, no closures created per sample.
- Morphing interpolates in normalised (slider) space via `toNorm`/`fromNorm`, so exponential params blend perceptually. Discrete (`options`) params round.
- Web Audio only allows feedback cycles that contain a `DelayNode`; a cycle without one goes silent.
