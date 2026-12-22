import './style.css'
import { Patch, type PatchDoc } from './model/patch'
import { SPECS } from './model/specs'
import { EXAMPLES, loadExample } from './model/examples'
import type { AudioEngine } from './engine/types'
import { WasmEngine } from './engine/wasmEngine'
import { WebAudioEngine } from './engine/webAudioEngine'
import { Patcher } from './ui/patcher'
import { MorphPad } from './ui/morph'

const STORAGE_KEY = 'fractal-units.patch'
const OLD_STORAGE_KEY = 'loam.patch' // before the rename; read once, then dropped
const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!

const patch = new Patch()
// The Rust engine is the default; ?engine=webaudio runs the original Web Audio one for comparison.
const engine: AudioEngine =
  new URLSearchParams(location.search).get('engine') === 'webaudio' ? new WebAudioEngine(patch) : new WasmEngine(patch)

// Handy from the browser console while developing: app.patch.doc, app.engine, …
if (import.meta.env.DEV) Object.assign(window, { app: { patch, engine } })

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
  const patcher = new Patcher($('#patcher'), patch, engine)
  new MorphPad($<HTMLCanvasElement>('#morph'), patch)

  // Add-module menu, grouped by category.
  const add = $<HTMLSelectElement>('#add')
  for (const cat of ['source', 'process', 'utility'] as const) {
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

  $('#save').onclick = () => {
    const blob = new Blob([JSON.stringify(patch.serialize(), null, 2)], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = 'patch.fractal-units.json'
    a.click()
    URL.revokeObjectURL(a.href)
  }
  const file = $<HTMLInputElement>('#open-file')
  $('#open').onclick = () => file.click()
  file.onchange = async () => {
    const f = file.files?.[0]
    if (!f) return
    try {
      patch.load(JSON.parse(await f.text()) as PatchDoc)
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

  // Autosave.
  let timer = 0
  patch.on(() => {
    clearTimeout(timer)
    timer = window.setTimeout(() => localStorage.setItem(STORAGE_KEY, JSON.stringify(patch.serialize())), 400)
  })
}
