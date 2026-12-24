import { appUrl, IN_APP, openExternal, saveFile } from './platform'
import './style.css'
import { version } from '../package.json'
import { Patch, type PatchDoc } from './model/patch'
import { SPECS } from './model/specs'
import { EXAMPLES, loadExample } from './model/examples'
import { GALLERY, gallerySubmitUrl } from './model/gallery'
import { decodePatch, encodePatch, isPatchHash } from './model/share'
import type { AudioEngine, Recording } from './engine/types'
import { WasmEngine } from './engine/wasmEngine'
import { NativeEngine } from './engine/nativeEngine'
import { newRoomName, RELAY, roomFromHash, Together, type TogetherState } from './ui/together'
import { WebAudioEngine } from './engine/webAudioEngine'
import { Patcher } from './ui/patcher'
import { Visuals } from './ui/visuals'
import { MorphPad } from './ui/morph'
import { SurfaceList } from './ui/surfaces'
import { MotionControls } from './ui/motion'
import { MidiControls } from './ui/midi'
import { CursorPhysics } from './ui/physics'
import { History } from './model/history'
import { Scenes } from './ui/scenes'
import { exportSamples, importSamples, type SampleBundle } from './engine/samples'

const STORAGE_KEY = 'fractal-units.patch'
const OLD_STORAGE_KEY = 'loam.patch' // before the rename; read once, then dropped
const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!

const params = new URLSearchParams(location.search)
// ?embed: a stripped-down player for other pages (see `startEmbed`).
const EMBED = params.has('embed')
if (EMBED) document.body.classList.add('embed')

const patch = new Patch()
// The Rust engine is the default: natively in the Mac app, as WebAssembly in a browser
// (?engine=wasm picks it in the app too). ?engine=webaudio runs the original Web Audio one for comparison.
const choice = params.get('engine')
const engine: AudioEngine =
  choice === 'webaudio' ? new WebAudioEngine(patch) : IN_APP && choice !== 'wasm' ? new NativeEngine(patch) : new WasmEngine(patch)

// Handy from the browser console while developing: app.patch.doc, app.engine, …
if (import.meta.env.DEV) Object.assign(window, { app: { patch, engine } })

let toastTimer = 0
function toast(text: string) {
  const t = $('#toast')
  t.textContent = text
  t.classList.add('show')
  clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => t.classList.remove('show'), 3500)
}

// A patch link (#p=…) opens that patch instead of the autosaved one.
// Decode it now, so the start screen can say what's about to open.
const sharedDoc: Promise<PatchDoc | null> = isPatchHash(location.hash)
  ? decodePatch(location.hash).catch((err) => {
      console.error('Could not read the patch link', err)
      return null
    })
  : Promise.resolve(null)
// A room link (#room=…) joins people playing a patch together.
const roomToJoin = roomFromHash(location.hash)
if (roomToJoin) {
  $('#start-shared').hidden = false
  $('#start-shared').textContent = 'Joining a room to play a patch together.'
}
sharedDoc.then((doc) => {
  if (!doc) return
  $('#start-shared').hidden = false
  $('#start-shared').textContent = `Opening a shared patch${doc.meta?.title ? `: "${doc.meta.title}"` : ''}.`
})

$('#version').textContent = `v${version}`
// Links to the repo: a new tab in the browser, the default browser in the Mac app.
for (const a of document.querySelectorAll<HTMLAnchorElement>('a.repo')) {
  a.addEventListener('click', (e) => { e.preventDefault(); openExternal(a.href) })
}

$('#start').addEventListener('click', async () => {
  $('#start').textContent = 'starting…'
  try {
    await engine.start()
  } catch (err) {
    console.error(err)
    $('#start').textContent = 'Start audio'
    $('#start-error').textContent = `The ${engine.name} engine failed to start: ${(err as Error).message}`
    return
  }
  $('#start-overlay').remove()
  boot()
})

function boot() {
  const patcher = new Patcher($('#patcher'), patch, engine, toast)
  new Visuals(patch, patcher, engine, $<HTMLButtonElement>('#scopes'))
  const pad = new MorphPad($<HTMLCanvasElement>('#morph'), patch)
  const motion = new MotionControls($('#motion'), patch, pad)
  const physics = new CursorPhysics($('#physics'), patch, pad, () => motion.playing)
  const midi = new MidiControls(patch, $<HTMLButtonElement>('#midi'), $('#midi-axes'), toast)
  const undo = new History(patch)
  const scenes = new Scenes($('#scenes'), patch)
  new SurfaceList($('#surfaces'), patch, toast)
  if (import.meta.env.DEV) Object.assign((window as unknown as { app: object }).app, { motion, midi, physics, undo, scenes })

  // Undo and redo: toolbar buttons, ⌘Z / ⇧⌘Z (Ctrl+Z / Ctrl+Y elsewhere).
  const mac = /Mac|iPhone|iPad/.test(navigator.platform)
  const undoBtn = $<HTMLButtonElement>('#undo')
  const redoBtn = $<HTMLButtonElement>('#redo')
  undoBtn.title = `Undo (${mac ? '⌘Z' : 'Ctrl+Z'})`
  redoBtn.title = `Redo (${mac ? '⇧⌘Z' : 'Ctrl+Y'})`
  undoBtn.onclick = () => undo.undo()
  redoBtn.onclick = () => undo.redo()
  const showUndo = () => {
    undoBtn.disabled = !undo.canUndo
    redoBtn.disabled = !undo.canRedo
  }
  undo.onChange(showUndo)
  document.addEventListener('keydown', (ev) => {
    if (!(mac ? ev.metaKey : ev.ctrlKey) || ev.altKey) return
    const t = ev.target as HTMLElement
    // Leave text fields their own undo.
    if (t.isContentEditable || t instanceof HTMLTextAreaElement || (t instanceof HTMLInputElement && t.type !== 'range' && t.type !== 'checkbox')) return
    const key = ev.key.toLowerCase()
    if (key === 'z' && !ev.shiftKey) undo.undo()
    else if ((key === 'z' && ev.shiftKey) || (key === 'y' && !mac)) undo.redo()
    else return
    ev.preventDefault()
  })

  // Add-module menu, grouped by category.
  const add = $<HTMLSelectElement>('#add')
  for (const cat of ['source', 'process', 'modulation', 'rhythm', 'utility'] as const) {
    const group = document.createElement('optgroup')
    group.label = cat
    for (const s of SPECS.filter((s) => s.category === cat)) group.append(new Option(s.label, s.type))
    add.append(group)
  }
  add.onchange = () => {
    if (!add.value) return
    const { x, y } = patcher.visibleCenter()
    patch.addNode(add.value, x, y)
    add.value = ''
  }

  $('#capture').onclick = () => patch.capturePreset()

  $('#new').onclick = () => confirm('Clear the patch?') && patch.clear()
  // Built-in examples, the gallery, and a way to send a patch in.
  const examples = $<HTMLSelectElement>('#examples')
  const group = (label: string, options: HTMLOptionElement[]) => {
    const g = document.createElement('optgroup')
    g.label = label
    g.append(...options)
    examples.append(g)
  }
  group('examples', EXAMPLES.map((ex) => new Option(ex.title, ex.id)))
  if (GALLERY.length) group('gallery', GALLERY.map((g) => new Option(`${g.title} · ${g.author}`, `gallery:${g.id}`)))
  group('share', [new Option('send this patch to the gallery…', 'submit')])
  const replace = (title: string) => !patch.doc.nodes.length || confirm(`Replace the current patch with "${title}"?`)
  examples.onchange = async () => {
    const value = examples.value
    examples.value = ''
    if (value === 'submit') {
      const link = `${appUrl()}#${await encodePatch(patch.serialize())}`
      openExternal(gallerySubmitUrl(link, patch.doc.meta?.title ?? 'untitled'))
      toast('Fill in the form on GitHub to send your patch in.')
      return
    }
    const g = GALLERY.find((e) => `gallery:${e.id}` === value)
    if (g && replace(g.title)) return patch.load(structuredClone(g.doc))
    const ex = EXAMPLES.find((e) => e.id === value)
    if (ex && replace(ex.title)) loadExample(patch, ex)
  }

  // Title and notes of the current patch (examples have them; New clears them).
  const showMeta = () => {
    const meta = patch.doc.meta
    $('#patch-info').hidden = !meta
    $('#patch-title').textContent = meta?.title ?? ''
    $('#patch-author').hidden = !meta?.author
    $('#patch-author').textContent = meta?.author ? `by ${meta.author}` : ''
    $('#patch-notes').textContent = meta?.notes ?? ''
  }
  patch.on((e) => e.kind === 'meta' && showMeta())

  $('#save').onclick = async () => {
    // The file embeds the Looper audio it uses, so it plays the same anywhere.
    const doc = patch.serialize()
    const refs = doc.nodes.flatMap((n) => (n.sample ? [n.sample] : []))
    const samples = refs.length ? await exportSamples(refs) : {}
    const file = Object.keys(samples).length ? { ...doc, samples } : doc
    const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' })
    const title = (patch.doc.meta?.title ?? 'patch').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'patch'
    await saveFile(`${title}.fractal-units.json`, blob)
  }
  $('#embed').onclick = async () => {
    const src = `${appUrl()}?embed#${await encodePatch(patch.serialize())}`
    const title = (patch.doc.meta?.title ?? 'Fractal Units patch').replace(/"/g, '&quot;')
    const html = `<iframe src="${src}" title="${title}" width="360" height="560" style="border:0;border-radius:8px" allow="autoplay; microphone"></iframe>`
    try {
      await navigator.clipboard.writeText(html)
      toast('Embed code copied: paste it into your page’s HTML.')
    } catch {
      prompt('Copy this HTML into your page:', html)
    }
  }
  $('#share').onclick = async () => {
    const url = `${appUrl()}#${await encodePatch(patch.serialize())}`
    const hasAudio = patch.doc.nodes.some((n) => n.sample)
    const note = hasAudio ? ' Looper audio isn\'t included: use Save for a file that has it.' : ''
    try {
      await navigator.clipboard.writeText(url)
      toast(`Link copied (${url.length} characters).${note}`)
    } catch {
      // No clipboard access: put the link where it can be copied by hand.
      if (IN_APP) return void prompt(`Copy this link:${note}`, url)
      history.replaceState(null, '', url)
      toast(`Couldn't copy automatically: the link is in the address bar.${note}`)
    }
  }

  // Record the output to a WAV file.
  const MAX_SECONDS = 60 * 60 // about 1.3 GB at 44.1 kHz; keeps the tab from running out of memory
  const recBtn = $<HTMLButtonElement>('#record')
  let recorder: Recording | null = null
  let recTimer = 0
  const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
  const stopRecording = async () => {
    if (!recorder?.recording) return
    clearInterval(recTimer)
    recBtn.textContent = 'saving…'
    const blob = await recorder.stop()
    const seconds = recorder.seconds // after stop: includes the last chunk
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
    const title = (patch.doc.meta?.title ?? 'patch').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    const saved = await saveFile(`fractal-units-${title}-${stamp}.wav`, blob)
    recBtn.textContent = '● Record'
    recBtn.classList.remove('on')
    const length = seconds < 60 ? `${seconds.toFixed(1)} s` : clock(seconds)
    toast(saved ? `Saved ${length} of audio (${(blob.size / 1e6).toFixed(1)} MB).` : 'Recording discarded.')
  }
  recBtn.onclick = async () => {
    if (recorder?.recording) return stopRecording()
    recorder ??= engine.recorder()
    if (!recorder) return
    await recorder.start()
    recBtn.classList.add('on')
    const show = () => {
      recBtn.textContent = `■ ${clock(recorder!.seconds)} · ${(recorder!.bytes / 1e6).toFixed(1)} MB`
      if (recorder!.seconds >= MAX_SECONDS) {
        toast('Stopped at one hour.')
        stopRecording()
      }
    }
    show()
    recTimer = window.setInterval(show, 250)
  }
  if (import.meta.env.DEV) Object.assign((window as unknown as { app: object }).app, { recorder: () => recorder })

  const file = $<HTMLInputElement>('#open-file')
  $('#open').onclick = () => file.click()
  file.onchange = async () => {
    const f = file.files?.[0]
    if (!f) return
    try {
      const doc = JSON.parse(await f.text()) as PatchDoc & { samples?: SampleBundle }
      await importSamples(doc.samples).catch((err) => {
        console.error(err)
        toast('This patch has Looper audio, but this browser couldn’t store it.')
      })
      delete doc.samples
      patch.load(doc)
    } catch (err) {
      alert(`Could not open patch: ${err}`)
    }
    file.value = ''
  }

  const power = $<HTMLButtonElement>('#power')
  const showPower = () => {
    power.textContent = `${engine.name} · ${engine.running ? 'audio on' : 'audio off'}`
    power.classList.toggle('off', !engine.running)
  }
  power.onclick = async () => {
    await engine.toggle()
    showPower()
  }
  showPower()
  if (engine instanceof NativeEngine) void mountDeviceMenu(engine)

  if (EMBED) return startEmbed(undo)

  // Restore the last session, or start with the demo.
  const old = localStorage.getItem(OLD_STORAGE_KEY)
  if (old !== null) {
    if (localStorage.getItem(STORAGE_KEY) === null) localStorage.setItem(STORAGE_KEY, old)
    localStorage.removeItem(OLD_STORAGE_KEY)
  }
  const saved = localStorage.getItem(STORAGE_KEY)
  try {
    if (saved) patch.load(JSON.parse(saved))
    else loadExample(patch, EXAMPLES[0])
  } catch {
    loadExample(patch, EXAMPLES[0])
  }
  // Start with nothing to undo: the restored session is where you begin.
  undo.reset()

  const openShared = (doc: PatchDoc) => {
    // Keep the previous session one step back, in case the link replaced work.
    const current = localStorage.getItem(STORAGE_KEY)
    if (current) localStorage.setItem(`${STORAGE_KEY}.before-link`, current)
    patch.load(doc)
    // Drop the fragment, so reloading keeps your edits instead of reopening the link.
    history.replaceState(null, '', location.pathname + location.search)
    toast(`Opened a shared patch${doc.meta?.title ? `: "${doc.meta.title}"` : ''}.`)
  }
  sharedDoc.then((doc) => {
    if (doc) openShared(doc)
    else if (isPatchHash(location.hash)) toast('That patch link could not be read.')
  })
  // A link pasted into this tab's address bar only changes the fragment.
  window.addEventListener('hashchange', async () => {
    if (!isPatchHash(location.hash)) return
    try {
      const doc = await decodePatch(location.hash)
      if (!patch.doc.nodes.length || confirm('Replace the current patch with the one in this link?')) openShared(doc)
    } catch {
      toast('That patch link could not be read.')
    }
  })

  mountTogether(undo)

  // Autosave, at most every half second. (A debounce would never fire while
  // a morph loop keeps changing the patch.)
  let timer = 0
  patch.on(() => {
    if (timer) return
    timer = window.setTimeout(() => {
      timer = 0
      localStorage.setItem(STORAGE_KEY, JSON.stringify(patch.serialize()))
    }, 500)
  })
}

/**
 * Embed mode plays the patch it was given (a #p= link, or ?example=<id>) and
 * never reads or writes the visitor's own saved patch.
 */
function startEmbed(undo: History) {
  $('#embed-bar').hidden = false
  const power = $<HTMLButtonElement>('#embed-power')
  const showPower = () => {
    power.textContent = engine.running ? '■ stop' : '▶ play'
    power.classList.toggle('off', !engine.running)
  }
  power.onclick = async () => {
    await engine.toggle()
    showPower()
  }
  showPower()
  sharedDoc.then(async (doc) => {
    if (doc) patch.load(doc)
    else loadExample(patch, EXAMPLES.find((e) => e.id === params.get('example')) ?? EXAMPLES[0])
    undo.reset()
    $('#embed-title').textContent = patch.doc.meta?.title ?? 'Fractal Units'
    $<HTMLAnchorElement>('#embed-open').href = `${location.origin}${location.pathname}#${await encodePatch(patch.serialize())}`
  })
}

/** The Mac app's output device menu, next to the audio button. */
async function mountDeviceMenu(native: NativeEngine) {
  const select = document.createElement('select')
  select.id = 'device'
  select.title = 'Audio output device'
  const fill = async () => {
    const names = await native.devices()
    select.replaceChildren(...names.map((n) => new Option(n, n)))
    if (native.currentDevice) select.value = native.currentDevice
  }
  select.onfocus = () => void fill() // devices come and go
  select.onchange = async () => {
    try {
      await native.setDevice(select.value)
      toast(`Playing through ${select.value}.`)
    } catch (err) {
      toast(`Couldn't use ${select.value}: ${(err as Error).message}`)
      await fill()
    }
  }
  $('#power').after(select)
  await fill()
}

/** Playing together: the toolbar button, and joining from a room link. */
function mountTogether(undo: History) {
  const together = new Together(patch, undo, params.get('relay') ?? RELAY)
  const btn = $<HTMLButtonElement>('#together')
  const linkFor = (room: string) => `${appUrl()}#room=${room}`
  together.onState = (s: TogetherState) => {
    btn.classList.toggle('on', s.kind === 'on')
    btn.classList.toggle('lost', s.kind === 'lost')
    btn.textContent = s.kind === 'off' ? 'Together' : s.kind === 'connecting' ? 'together…' : s.kind === 'on' ? `together · ${s.peers}` : 'together ⚠'
    btn.title = s.kind === 'off' ? 'Play this patch together with others: copies a link to a room' : s.kind === 'lost' ? `${s.why}. Click to leave the room.` : `In a room (${linkFor(s.room)}). Click to leave.`
    if (s.kind === 'lost' && !s.why.includes('retrying')) toast(`Couldn't play together: ${s.why}.`)
  }
  together.onJoined = (doc) => toast(`Joined${doc.meta?.title ? ` "${doc.meta.title}"` : ' the room'}: everyone here edits the same patch.`)
  const join = (room: string, own: boolean) => {
    if (!own) {
      // Keep the previous session one step back, since the room's patch replaces it.
      const current = localStorage.getItem(STORAGE_KEY)
      if (current) localStorage.setItem(`${STORAGE_KEY}.before-room`, current)
    }
    together.join(room, own)
  }
  btn.onclick = async () => {
    if (together.state.kind !== 'off') {
      if (!confirm('Leave the room? Your patch stays as it is.')) return
      together.leave()
      history.replaceState(null, '', location.pathname + location.search)
      return
    }
    const room = newRoomName()
    history.replaceState(null, '', `${location.pathname}${location.search}#room=${room}`)
    join(room, true)
    const link = linkFor(room)
    try {
      await navigator.clipboard.writeText(link)
      toast('Room open, link copied: send it to whoever you want to play with.')
    } catch {
      prompt('Room open. Send this link to whoever you want to play with:', link)
    }
  }
  if (roomToJoin) join(roomToJoin, false)
  window.addEventListener('hashchange', () => {
    const room = roomFromHash(location.hash)
    if (room && room !== (together.state.kind === 'off' ? null : together.state.room)) join(room, false)
  })
  if (import.meta.env.DEV) Object.assign((window as unknown as { app: object }).app, { together })
}
