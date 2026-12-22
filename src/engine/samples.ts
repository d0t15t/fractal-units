// Audio files used by Looper modules, kept in this browser's IndexedDB.
//
// A patch only stores a reference to a file ({ id, name }), where the id is a
// hash of the file's bytes. So the same file loaded twice is stored once, and
// autosave, undo and reloading all find the audio again. A saved patch file
// embeds the audio it uses (see `exportSamples`), so it also plays elsewhere.
// Share links carry only the reference: audio is too big for a URL.

import type { SampleRef } from '../model/patch'

export interface StoredSample { name: string; type: string; data: ArrayBuffer }
/** How a saved patch file carries its audio: base64 file bytes by id. */
export type SampleBundle = Record<string, { name: string; type: string; base64: string }>

const DB = 'fractal-units'
const STORE = 'samples'

let db: Promise<IDBDatabase> | null = null

function open(): Promise<IDBDatabase> {
  return (db ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => {
      db = null
      reject(req.error)
    }
  }))
}

function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const req = fn(d.transaction(STORE, mode).objectStore(STORE))
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      }),
  )
}

async function hash(data: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  return [...digest.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Store an audio file and return the reference a patch keeps. */
export async function putSample(file: Blob, name: string): Promise<SampleRef> {
  const data = await file.arrayBuffer()
  const id = await hash(data)
  const stored: StoredSample = { name, type: file.type, data }
  await run('readwrite', (s) => s.put(stored, id))
  return { id, name }
}

export function getSample(id: string): Promise<StoredSample | undefined> {
  return run('readonly', (s) => s.get(id) as IDBRequest<StoredSample | undefined>)
}

function toBase64(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data)
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

function fromBase64(b64: string): ArrayBuffer {
  const s = atob(b64)
  const bytes = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i)
  return bytes.buffer
}

/** The audio behind these references, for embedding in a saved patch. Missing ones are left out. */
export async function exportSamples(refs: SampleRef[]): Promise<SampleBundle> {
  const out: SampleBundle = {}
  for (const { id } of refs) {
    if (out[id]) continue
    const s = await getSample(id).catch(() => undefined)
    if (s) out[id] = { name: s.name, type: s.type, base64: toBase64(s.data) }
  }
  return out
}

/** Store the audio embedded in a saved patch, so its Loopers find it. */
export async function importSamples(bundle: SampleBundle | undefined): Promise<void> {
  for (const [id, s] of Object.entries(bundle ?? {})) {
    if (typeof s?.base64 !== 'string') continue
    const stored: StoredSample = { name: s.name, type: s.type, data: fromBase64(s.base64) }
    await run('readwrite', (st) => st.put(stored, id))
  }
}

// ── for the engines ────────────────────────────────────────────────────

/** Decode a Looper's audio at the context's rate (so the engine needs no resampling). */
export async function decodeSample(ctx: BaseAudioContext, ref: SampleRef): Promise<AudioBuffer> {
  const s = await getSample(ref.id)
  if (!s) throw new MissingSample(ref.name)
  // decodeAudioData takes ownership of the buffer, so give it a copy.
  return ctx.decodeAudioData(s.data.slice(0))
}

export class MissingSample extends Error {}

/**
 * What the engine is doing with a Looper's audio, for the label next to it.
 * `ready` and `none` show the file name (or the prompt); the others replace it.
 */
export type SampleStatus = 'none' | 'decoding' | 'ready' | 'missing' | 'error'

const statusListeners = new Set<(id: string, s: SampleStatus) => void>()
const statuses = new Map<string, SampleStatus>()

export function setSampleStatus(id: string, s: SampleStatus) {
  statuses.set(id, s)
  for (const fn of statusListeners) fn(id, s)
}

export function sampleStatus(id: string): SampleStatus {
  return statuses.get(id) ?? 'none'
}

export function onSampleStatus(fn: (id: string, s: SampleStatus) => void): () => void {
  statusListeners.add(fn)
  return () => statusListeners.delete(fn)
}

/**
 * Load a Looper's audio and hand it to `deliver`, reporting progress. Only the
 * latest request per module delivers, so quick changes can't arrive out of order.
 */
const latest = new Map<string, number>()
export async function loadSample(ctx: BaseAudioContext, id: string, ref: SampleRef | undefined, deliver: (b: AudioBuffer | null) => void) {
  const token = (latest.get(id) ?? 0) + 1
  latest.set(id, token)
  if (!ref) {
    deliver(null)
    setSampleStatus(id, 'none')
    return
  }
  setSampleStatus(id, 'decoding')
  try {
    const buf = await decodeSample(ctx, ref)
    if (latest.get(id) !== token) return
    deliver(buf)
    setSampleStatus(id, 'ready')
  } catch (err) {
    if (latest.get(id) !== token) return
    deliver(null)
    setSampleStatus(id, err instanceof MissingSample ? 'missing' : 'error')
  }
}
