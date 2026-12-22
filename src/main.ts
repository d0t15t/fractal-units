import './style.css'
import { version } from '../package.json'
import { Patch, type PatchDoc } from './model/patch'
import { SPECS } from './model/specs'
import { EXAMPLES, loadExample } from './model/examples'
import { decodePatch, encodePatch, isPatchHash } from './model/share'
import type { AudioEngine } from './engine/types'
import { WasmEngine } from './engine/wasmEngine'
import { WebAudioEngine } from './engine/webAudioEngine'
import { Patcher } from './ui/patcher'
import { Visuals } from './ui/visuals'
import { MorphPad } from './ui/morph'
import { MotionControls } from './ui/motion'
import { MidiControls } from './ui/midi'
import { Recorder } from './engine/recorder'
import { CursorPhysics } from './ui/physics'
import { History } from './model/history'
import { Scenes } from './ui/scenes'
import { exportSamples, importSamples, type SampleBundle } from './engine/samples'

const STORAGE_KEY = 'fractal-units.patch'
const OLD_STORAGE_KEY = 'loam.patch' // before the rename; read once, then dropped
const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!

const patch = new Patch()
// The Rust engine is the default; ?engine=webaudio runs the original Web Audio one for comparison.
const engine: AudioEngine =
  new URLSearchParams(location.search).get('engine') === 'webaudio' ? new WebAudioEngine(patch) : new WasmEngine(patch)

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
sharedDoc.then((doc) => {
  if (!doc) return
  $('#start-shared').hidden = false
  $('#start-shared').textContent = `Opening a shared patch${doc.meta?.title ? `: "${doc.meta.title}"` : ''}.`
})

$('#version').textContent = `v${version}`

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
  for (const cat of ['source', 'process', 'modulation', 'utility'] as const) {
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
  const examples = $<HTMLSelectElement>('#examples')
  for (const ex of EXAMPLES) examples.add(new Option(ex.title, ex.id))
  examples.onchange = () => {
    const ex = EXAMPLES.find((e) => e.id === examples.value)
    examples.value = ''
    if (ex && (!patch.doc.nodes.length || confirm(`Replace the current patch with "${ex.title}"?`))) loadExample(patch, ex)
  }

  // Title and notes of the current patch (examples have them; New clears them).
  const showMeta = () => {
    const meta = patch.doc.meta
    $('#patch-info').hidden = !meta
    $('#patch-title').textContent = meta?.title ?? ''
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
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = 'patch.fractal-units.json'
    a.click()
    URL.revokeObjectURL(a.href)
  }
  $('#share').onclick = async () => {
    const url = `${location.origin}${location.pathname}#${await encodePatch(patch.serialize())}`
    const hasAudio = patch.doc.nodes.some((n) => n.sample)
    const note = hasAudio ? ' Looper audio isn\'t included: use Save for a file that has it.' : ''
    try {
      await navigator.clipboard.writeText(url)
      toast(`Link copied (${url.length} characters).${note}`)
    } catch {
      // No clipboard access: put the link where it can be copied by hand.
      history.replaceState(null, '', url)
      toast(`Couldn't copy automatically: the link is in the address bar.${note}`)
    }
  }

  // Record the output to a WAV file.
  const MAX_SECONDS = 60 * 60 // about 1.3 GB at 44.1 kHz; keeps the tab from running out of memory
  const recBtn = $<HTMLButtonElement>('#record')
  let recorder: Recorder | null = null
  let recTimer = 0
  const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
  const stopRecording = async () => {
    if (!recorder?.recording) return
    clearInterval(recTimer)
    recBtn.textContent = 'saving…'
    const blob = await recorder.stop()
    const seconds = recorder.seconds // after stop: includes the last chunk
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
    const title = (patch.doc.meta?.title ?? 'patch').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    a.download = `fractal-units-${title}-${stamp}.wav`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
    recBtn.textContent = '● Record'
    recBtn.classList.remove('on')
    const length = seconds < 60 ? `${seconds.toFixed(1)} s` : clock(seconds)
    toast(`Saved ${length} of audio (${(blob.size / 1e6).toFixed(1)} MB).`)
  }
  recBtn.onclick = async () => {
    if (recorder?.recording) return stopRecording()
    if (!engine.context || !engine.output) return
    recorder ??= new Recorder(engine.context, engine.output)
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
