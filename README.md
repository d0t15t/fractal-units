<p align="center"><img src="docs/logo/banner.svg" alt="Fractal Units: a modular instrument for building sounds" width="720"></p>

# Fractal Units

A modular instrument for building sounds, in the spirit of classic
live-electronics tools: wire modules together on a canvas (grains, feedback,
resonators, spectral freezes), then play the whole patch from a 2D **morph
surface** that blends between saved presets. Play it alone, or with others in
the same patch at the same time.

- **Try it in the browser: https://d0t15t.github.io/fractal-units/** (desktop
  Chrome, Edge or Firefox)
- **Download for Mac:** the `.dmg` from the
  [latest release](https://github.com/d0t15t/fractal-units/releases/latest)
  (Apple Silicon and Intel). The app isn't signed by Apple yet, so the first
  time, right-click it and choose **Open**, then confirm (or allow it under
  *System Settings → Privacy & Security*).

Turn your volume down before you press **Start audio**: feedback patches get loud.

## Getting started

1. Press **Start audio**. The last patch you had opens, or the starter patch.
2. Pick an example from **examples…** to hear what's possible: each one comes
   with notes in the sidebar and named presets on the morph surface.
3. Add modules from **+ add module**. Drag from an **output** dot (the right
   side of a module) to an **input** dot to connect them; click a cable to
   remove it. A patch is heard through its **Output** module.
4. Set the sliders the way you like, then press **Capture preset at cursor**:
   the settings are saved as a preset where the morph cursor is. Move the cursor
   somewhere else, change the sliders, and capture again.
5. Drag across the morph surface: the sound blends between the presets, the
   nearer ones counting more.

Your patch saves itself as you go. **Save** and **Open…** work with patch files.

## Playing it

### Patching

- **Modulation:** drag from any output onto a parameter, usually from an LFO,
  Random or Envelope Follower module (the purple ones). Each route gets a depth
  slider under its parameter.
- **Rhythm:** a **Clock** sends a pulse on every tick and another on the first
  tick of each bar. Plug it into a **Step Sequencer**, and the sequencer's
  *gate* into a **Drum** or an **Envelope** (the coral modules). In the
  sequencer's grid, drag the bars to set each step's value and click the
  squares to turn steps on; *euclid* mode spreads a number of hits evenly
  instead. The *value* output can modulate any parameter, such as a Tone's
  pitch. Steps are ordinary parameters, so the morph surface blends between
  rhythms and undo, links and playing together include them.
- **Feedback:** any cable can loop back, with no delay needed in the loop. The
  master bus has a DC blocker and a limiter, so runaway loops stay contained.
- **Looper audio:** the file you load is kept on your computer, so it's still
  there after a reload. **Save** writes a patch file with the audio inside.
- **Undo and redo:** ↶ ↷ in the toolbar, or ⌘Z / ⇧⌘Z (Ctrl+Z / Ctrl+Y on
  Windows and Linux). A slider drag is one step. Moving the morph cursor is
  playing, not editing, so it's never undone.

### The morph surface

- **Presets:** drag a numbered point to move it; Alt-click deletes it.
- **Gravity:** drag a preset's dashed ring (or scroll over it) to make it pull
  harder or softer in the blend, from ¼× to 4×. Double-click the ring to reset it.
- **Cursor physics:** set **after a flick** to *drift* or *orbit presets*, then
  throw the cursor. Drift slows with friction and bounces off the edges; orbit
  also pulls the cursor towards every preset, like gravity. Grab it to stop it.
- **Morph recording:** press **● rec**, then drag the cursor once; when you let
  go, the gesture loops. Grab the cursor to take over while it plays, and change
  the speed from ¼× to 4×.
- **Multi-touch:** on a touchscreen each finger blends on its own and the sound
  is their average, so two fingers can hold two presets at once.
- **Several surfaces:** **+ surface** adds another surface under the main one.
  Press **assign** and click parameters in the patch to give them to it (click
  again to give one back, Esc finishes). It has its own presets and cursor and
  blends only its parameters, while the main surface blends everything else, so
  two hands can play two parts of the patch. **×** removes it.

### Performing

- **Scenes:** **+ scene** snapshots every parameter. Click a scene, or press
  **1–9**, to crossfade to it over the fade time (or cut, at 0). Shift-click
  overwrites a scene, double-click renames it, Alt-click deletes it.
- **MIDI:** the **MIDI** button asks for access, then turns on learn mode: click
  a parameter (or a morph surface's X or Y) and move a knob or fader to map it.
  Backspace unmaps, Esc finishes. Mappings are saved with the patch.
- **Recording:** **● Record** captures the output; pressing it again saves a WAV
  file (32-bit float, lossless). Recordings stop at one hour.
- **Audio device** (Mac app): choose the output from the menu next to the audio
  button.

### Seeing the sound

Every output port has a level meter (amber near full scale, red above it), long
enough cables carry a small scope (**Scopes** turns them off), and pointing at
any output or cable shows a larger scope with its level. Each Granulator draws
its grains: time runs right to left from now, height is stereo position, and
the shaded band is where new grains start.

## Sharing

- **Together:** press **Together** to open a room and copy its link, then send
  the link to whoever you want to play with (up to 12 people). Everyone in the
  room edits the same patch live: modules, cables, knobs, presets and the morph
  cursors. Each person hears it on their own computer, so only the edits travel,
  never the sound. The button shows how many are in the room; click it to leave.
  Your MIDI mappings stay your own, Looper audio isn't shared (send the patch
  file for that), and other people's edits never end up in your undo. Rooms live
  on a small relay ([relay/](relay/), at fu.dyss.net) and are gone when the last
  person leaves.
- **Patch links:** **Share link** copies a URL with the whole patch packed into
  it, so whoever opens it gets that exact patch. Looper audio is too big for a
  link: someone opening it elsewhere sees which file is missing.
- **Embedding:** **Embed** copies HTML for an `<iframe>` that plays the current
  patch on another page: just the morph surface, its scenes and a play button,
  with a link to the full app. An embed never touches the visitor's own saved
  patch. `?embed&example=<id>` embeds a built-in example.
- **Gallery:** patches people send in are listed under **gallery** in the
  examples menu, with their author. To send one, choose **examples… → send this
  patch to the gallery…**: it opens a GitHub form with your patch link filled in.
  See [src/gallery/](src/gallery/README.md) to add one by pull request.

## Modules

| Source | Process | Modulation | Rhythm | Utility |
|---|---|---|---|---|
| Tone, Live Input, Looper (audio file) | Granulator, Feedback Delay, Filter, Ring Mod, Resonator, Shimmer, Wavefolder, Spectral Freeze | LFO, Random, Envelope Follower | Clock, Step Sequencer (16 steps, Euclidean mode), Envelope, Drum (kick, snare, hi-hat, clap, metal) | Mixer (4→1), Output |

## Examples

| Example | Shows |
|---|---|
| Starter | the basic chain: tone → filter → granulator → delay |
| Grain cloud | the granulator alone turning a plain wave into texture |
| Dub sweep | morphing filter and delay time together; tape-style echo glides |
| Ring-mod bells | harmonic vs inharmonic ring modulation, and tremolo at low rates |
| Feedback howl | a self-sustaining loop with no delay module |
| Two voices, four corners | two chains into the mixer, blended from four corner presets |
| Movement (modulation) | LFO and Random modules moving filter, grain pitch and delay time |
| Singing resonators | wavefolder, resonator chord, shimmer echoes and an envelope follower together |
| Frozen chords | Spectral Freeze holding a moment of a grain cloud as an endless chord, clean or drifting |
| Drum machine | one Clock, four Euclidean sequencers and four drums; morph between rhythms |
| Step melody | a sequencer playing a pentatonic tune through an Envelope, its envelope opening the filter |
| Ringing rhythms | a clap rhythm ringing a Resonator whose root follows the steps, through a Shimmer |
| Live granular | granulating the microphone, including freeze (use headphones) |

## How it works

The audio engine is written in Rust. In the browser it runs as WebAssembly
inside a single AudioWorklet; in the Mac app the same engine runs natively on
CoreAudio. Modules process audio in 128-frame blocks, and a cable that loops
back reads the previous block, which is what makes feedback without a delay
possible.

The original Web Audio engine is still there for comparison (`?engine=webaudio`
in the URL). It has only the first nine modules (no modulation, rhythm,
Resonator, Shimmer, Wavefolder or Spectral Freeze), no meters or scopes, and
feedback loops there need a delay.

## Developing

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
| `npm run test:engine` | the engine's tests |
| `cargo test --manifest-path src-tauri/Cargo.toml` | the Mac app's native audio tests |
| `cargo test --manifest-path relay/Cargo.toml` | the relay's tests |
| `npx tauri dev` | the Mac app with live reload (needs the Xcode command line tools) |
| `npx tauri build` | `Fractal Units.app` and a `.dmg` in `src-tauri/target/release/bundle/` |

Inside the Mac app, `?engine=wasm` runs the browser engine instead. To try
playing together locally, run the relay (`cargo run` in `relay/`) and open the
app with `?relay=ws://127.0.0.1:8710`; [relay/README.md](relay/README.md) also
covers deploying it.

```
src/model/       patch document, module specs, param maths: plain data, no audio
src/ui/          patch canvas, morph surfaces, MIDI, playing together: edits the patch only
src/engine/      engines that follow patch events
  rustEngine.ts      the Rust engine as the UI sees it: patch events to engine messages
  wasmEngine.ts      ...running as WebAssembly in an AudioWorklet (browser)
  nativeEngine.ts    ...running natively in the Mac app, over Tauri's IPC
  samples.ts         Looper audio kept in IndexedDB, by content hash
  worklets/wasm-host.ts  runs the WASM engine on the audio thread
  webAudioEngine.ts  the original Web Audio engine
src/gallery/     gallery patches (saved patch files) and how to add one
src/platform.ts  what differs between the web page and the Mac app (saving files, links)
engine/          the Rust crate: graph, modules, C ABI for the worklet
src-tauri/       the Mac app: Tauri shell, native audio host (audio.rs) on cpal/CoreAudio
relay/           the relay for playing together (fu.dyss.net), with its deploy files
public/          logo, favicons and the link preview image (generated)
docs/logo/       the logo: guide, generator script, README banner
```

The UI never touches audio: it changes the `Patch`, and the engine follows its
events. Each push to `main` deploys the site; each release tag builds the Mac
app. The logo and its files come from one script: see
[docs/logo/README.md](docs/logo/README.md).

## Roadmap

See [ROADMAP.md](ROADMAP.md) for what's next, and the
[issues](https://github.com/d0t15t/fractal-units/issues) for the details of each
feature. Ideas and bug reports are welcome there.
