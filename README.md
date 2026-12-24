<p align="center"><img src="docs/logo/banner.svg" alt="Fractal Units: a modular instrument for building sounds" width="720"></p>

# Fractal Units

**Try it: https://d0t15t.github.io/fractal-units/** (desktop Chrome, Edge or Firefox; turn your volume down first)

A modular instrument for building sounds, in the spirit of classic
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

## Mac app

The same instrument as a Mac app, with the engine running natively on
CoreAudio instead of in the browser: lower latency, and you can pick the output
device from the menu next to the audio button. Everything else (patches, links,
the gallery, MIDI) works as on the web.

Download the `.dmg` from the
[latest release](https://github.com/d0t15t/fractal-units/releases/latest). The
app isn't signed by Apple yet, so the first time, right-click it and choose
**Open**, then confirm (or allow it under *System Settings → Privacy &
Security*).

To run or build it yourself (needs the Xcode command line tools):

```sh
npx tauri dev        # the app with live reload
npx tauri build      # Fractal Units.app and a .dmg in src-tauri/target/release/bundle/
```

Inside the app, `?engine=wasm` runs the browser engine instead, for comparison.

## Modules

| Source | Process | Modulation | Rhythm | Utility |
|---|---|---|---|---|
| Tone, Live Input, Looper (audio file) | Granulator, Feedback Delay, Filter, Ring Mod, Resonator, Shimmer, Wavefolder, Spectral Freeze | LFO, Random, Envelope Follower | Clock, Step Sequencer (16 steps, Euclidean mode), Envelope, Drum (kick, snare, hi-hat, clap, metal) | Mixer (4→1), Output |

The master bus has a DC blocker and a limiter. Any cable can form a feedback
loop: in the Rust engine a backward edge reads the previous 128-frame block, so
loops don't need a delay module in them.

## Playing it

- **Undo and redo:** ↶ ↷ in the toolbar, or ⌘Z / ⇧⌘Z (Ctrl+Z / Ctrl+Y on
  Windows and Linux). Covers modules, cables, modulation, parameters, presets,
  MIDI mappings and loading a patch; a slider drag is one step. Moving the
  morph cursor is playing, not editing, so it's never undone.
- **Looper audio:** the file you load is kept in this browser, so it's still
  there after a reload. **Save** writes a patch file with the audio inside, so
  it plays the same on another computer.
- **Modulation:** drag from any output onto a parameter, usually from an LFO or
  Random module. Each route gets a depth slider under its parameter. An Envelope
  Follower turns one sound's loudness into modulation for another. Rust engine only.
- **Rhythm:** a **Clock** sends a pulse on every tick and another on the first
  tick of each bar. Plug it into a **Step Sequencer**, and the sequencer's
  *gate* into a **Drum** or an **Envelope** (the coral modules). In the
  sequencer's grid, drag the bars to set each step's value and click the
  squares to turn steps on; *euclid* mode spreads a number of hits evenly
  instead. The *value* output can modulate any parameter, such as a Tone's
  pitch. Steps are ordinary parameters, so the morph surface blends between
  rhythms, and undo and patch links include them. Rust engine only.
- **Preset gravity:** drag a preset's dashed ring (or scroll over it) to make
  it pull harder or softer in the blend, from ¼× to 4×. Orbiting cursors feel
  it too. Double-click the ring to reset it.
- **Multi-touch:** on a touchscreen each finger blends on its own and the sound
  is their average, so two fingers can hold two presets at once.
- **Several surfaces:** **+ surface** adds another morph surface under the main
  one. Press **assign** and click parameters in the patch to give them to it
  (click again to give one back, Esc finishes); they get a dashed tag with the
  surface's name. It has its own presets (**capture**) and cursor and blends
  only its parameters, while the main surface blends everything else, so two
  hands can play two parts of the patch. **×** removes it and its parameters go
  back to the main surface. MIDI learn offers each surface's X and Y.
- **Scenes:** **+ scene** snapshots every parameter. Click a scene, or press
  **1–9**, to crossfade to it over the fade time (or cut, at 0). Shift-click
  overwrites a scene, double-click renames it, Alt-click deletes it. Recalling
  is playing, so it isn't undone; making and changing scenes is.
- **Morph recording:** press **● rec**, then drag the morph cursor once; when you
  let go, the gesture loops. Grab the cursor to take over while it plays, and
  change the speed from ¼× to 4×.
- **Cursor physics:** set **after a flick** to *drift* or *orbit presets*, then
  throw the cursor. Drift slows with friction and bounces off the edges; orbit
  also pulls the cursor towards every preset, like gravity. Grab it to stop it.
- **Recording:** **● Record** in the toolbar captures the output; pressing it
  again downloads a WAV file (32-bit float, lossless). Recordings stop at one hour.
- **Patch links:** **Share link** copies a URL with the whole patch packed into
  it, so whoever opens it gets that exact patch. Looper audio is too big for a
  link: someone opening it elsewhere sees which file is missing (use **Save** to
  pass audio on).
- **MIDI:** the **MIDI** button asks for access, then turns on learn mode: click
  a parameter (or a morph axis) and move a knob or fader to map it. Backspace
  unmaps, Esc finishes. Mappings are saved with the patch.
- **Seeing the sound** (Rust engine): every output port has a level meter (it
  turns amber near full scale and red above it), long enough cables carry a
  small scope (**Scopes** turns them off), and pointing at any output or cable
  shows a larger scope with its level. Each Granulator draws its grains: time
  runs right to left from now, height is stereo position, and the shaded band
  is where new grains start.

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
| Movement (modulation) | LFO and Random modules moving filter, grain pitch and delay time |
| Singing resonators | wavefolder, resonator chord, shimmer echoes and an envelope follower together (Rust engine only) |
| Frozen chords | Spectral Freeze holding a moment of a grain cloud as an endless chord, clean or drifting (Rust engine only) |
| Drum machine | one Clock, four Euclidean sequencers and four drums; morph between rhythms (Rust engine only) |
| Step melody | a sequencer playing a pentatonic tune through an Envelope, its envelope opening the filter (Rust engine only) |
| Ringing rhythms | a clap rhythm ringing a Resonator whose root follows the steps, through a Shimmer (Rust engine only) |
| Live granular | granulating the microphone, including freeze (use headphones) |

Examples are plain data in `src/model/examples.ts`.

## Gallery

Patches people send in are listed under **gallery** in the same menu, with
their author. To send one, choose **examples… → send this patch to the
gallery…**: it opens a GitHub form with your patch link filled in. Gallery
patches are saved patch files in [`src/gallery/`](src/gallery/README.md),
which also explains how to add one by pull request.

## Embedding

**Embed** in the toolbar copies HTML for an `<iframe>` that plays the current
patch on another page: just the morph surface, its scenes and a play button,
with a link to open it in the full app. An embed never reads or replaces the
visitor's own saved patch. `?embed&example=<id>` embeds a built-in example.

## Layout

```
src/model/     patch document, module specs, param maths: plain data, no audio
src/ui/        patch canvas and morph surface: edits the patch only
src/gallery/   gallery patches (saved patch files) and how to add one
src/engine/    engines that follow patch events
  rustEngine.ts      the Rust engine as the UI sees it: patch events to engine messages
  wasmEngine.ts      ...running as WebAssembly in an AudioWorklet (browser)
  nativeEngine.ts    ...running natively in the Mac app, over Tauri's IPC
  samples.ts         Looper audio kept in IndexedDB, by content hash
  worklets/wasm-host.ts  runs the WASM engine on the audio thread
  webAudioEngine.ts  the original Web Audio engine
engine/        the Rust crate: graph, modules, C ABI for the worklet
src-tauri/     the Mac app: Tauri shell, native audio host (audio.rs) on cpal/CoreAudio
src/platform.ts  what differs between the web page and the app (saving files, links)
public/        logo, favicons and the link preview image (generated)
docs/logo/     the logo: guide, generator script, README banner
```

The UI never touches audio. It changes the `Patch`, and the engine follows its
events. The Rust crate is host-agnostic: the browser drives it from an
AudioWorklet, the Mac app from a CoreAudio callback.

## Roadmap

See [ROADMAP.md](ROADMAP.md) for what's next, and the
[issues](https://github.com/d0t15t/fractal-units/issues) for the details of each
feature. Ideas and bug reports are welcome there.
