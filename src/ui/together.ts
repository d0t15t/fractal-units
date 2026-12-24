// Playing a patch together: everyone in a room edits the same patch and hears
// it on their own computer. A relay (relay/, running at fu.dyss.net) passes
// messages between the people in a room; it knows nothing about patches.
//
// What travels:
// - Parameter changes and cursor moves as small messages, coalesced to at
//   most one per parameter or cursor every frame. Everyone morphs locally
//   from the shared cursors, so parameter changes the morph surface makes
//   (`auto`) are never sent.
// - Everything else (modules, cables, presets, scenes…) as the whole
//   document, naming the document it was based on (the last one its sender
//   saw come through the relay). Receivers apply only the differences
//   between the two, on top of their own patch, so edits two people make at
//   the same moment are both kept. The relay sends documents back to their
//   sender too, which is how a sender learns its document went through.
// - When someone joins, the person longest in the room is asked for the patch.
//
// Each person keeps their own MIDI mappings, and Looper audio is not shared
// (only the file's name and id, as with patch links). Remote changes never
// become undo steps.

import type { Patch, PatchDoc, PatchEvent } from '../model/patch'
import { applyDoc, type History } from '../model/history'

export const RELAY = 'wss://fu.dyss.net'

export function roomFromHash(hash: string): string | null {
  const m = /^#room=([A-Za-z0-9_-]{6,40})$/.exec(hash)
  return m ? m[1] : null
}

export function newRoomName() {
  const bytes = crypto.getRandomValues(new Uint8Array(9))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_')
}

type Incoming =
  | { t: 'peers'; n: number }
  | { t: 'need' }
  | { t: 'error'; why: string }
  | { t: 'doc'; id: string; base: string | null; doc: PatchDoc }
  | { t: 'param'; id: string; name: string; value: number }
  | { t: 'cursor'; x: number; y: number; s?: string }

export type TogetherState =
  | { kind: 'off' }
  | { kind: 'connecting'; room: string }
  | { kind: 'on'; room: string; peers: number }
  | { kind: 'lost'; room: string; why: string }

/** What decides whether a 'presets' event was a real change or only a cursor move. */
const structure = (d: PatchDoc) => JSON.stringify({ p: d.presets, s: (d.surfaces ?? []).map((s) => ({ ...s, cursor: 0 })) })
const RETRY_MS = [1000, 2000, 5000, 10000]
/** Recent documents kept, to apply later ones as differences from them. */
const KEEP_DOCS = 32

export class Together {
  private ws: WebSocket | null = null
  private room: string | null = null
  private readonly me = Math.random().toString(36).slice(2, 10)
  private seq = 0
  /** Recent documents by id, without MIDI mappings. */
  private docs = new Map<string, PatchDoc>()
  /** The latest document that came through the relay. */
  private agreed: string | null = null
  /** Set when we joined someone else's room and haven't got the patch yet. */
  private waitingForPatch = false
  private applying = false
  private docTimer = 0
  private flushTimer = 0
  private params = new Map<string, { id: string; name: string; value: number }>()
  private cursors = new Map<string, { x: number; y: number; s?: string }>()
  private lastStructure = ''
  private retries = 0
  private retryTimer = 0
  state: TogetherState = { kind: 'off' }
  onState: (s: TogetherState) => void = () => {}
  /** Called with the patch the room had when we joined. */
  onJoined: (doc: PatchDoc) => void = () => {}

  constructor(
    private patch: Patch,
    private history: History,
    private relay = RELAY,
  ) {
    patch.on((e) => this.handle(e))
  }

  get connected() {
    return this.ws?.readyState === WebSocket.OPEN
  }

  /** Open a room. `own`: we made it, so our patch is the room's patch. */
  join(room: string, own: boolean) {
    this.leave()
    this.room = room
    this.waitingForPatch = !own
    this.retries = 0
    this.connect()
  }

  leave() {
    clearTimeout(this.retryTimer)
    const ws = this.ws
    this.ws = null
    this.room = null
    ws?.close()
    this.setState({ kind: 'off' })
  }

  private connect() {
    const room = this.room
    if (!room) return
    this.setState({ kind: 'connecting', room })
    const ws = new WebSocket(`${this.relay}/r/${room}`)
    this.ws = ws
    ws.onopen = () => {
      this.retries = 0
      this.lastStructure = structure(this.patch.doc)
      this.docs.clear()
      this.agreed = null
    }
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return
      try {
        this.receive(JSON.parse(ev.data as string) as Incoming)
      } catch (err) {
        console.error('[together]', err)
      }
    }
    ws.onclose = () => {
      if (this.ws !== ws) return // left on purpose
      this.ws = null
      if (this.state.kind === 'lost') return
      // Try again a few times; after a reconnect someone sends us the patch again.
      const wait = RETRY_MS[Math.min(this.retries++, RETRY_MS.length - 1)]
      this.setState({ kind: 'lost', room, why: 'connection lost, retrying…' })
      this.retryTimer = window.setTimeout(() => {
        if (this.room === room && !this.ws) {
          this.waitingForPatch = true
          this.connect()
        }
      }, wait)
    }
  }

  private setState(s: TogetherState) {
    this.state = s
    this.onState(s)
  }

  private send(m: object) {
    if (this.connected) this.ws!.send(JSON.stringify(m))
  }

  private receive(m: Incoming) {
    switch (m.t) {
      case 'peers':
        if (this.room) this.setState({ kind: 'on', room: this.room, peers: m.n })
        // Alone in the room: nobody will send a patch, so ours is the room's.
        if (m.n === 1) this.waitingForPatch = false
        return
      case 'need':
        return this.sendDoc()
      case 'error':
        if (this.room) this.setState({ kind: 'lost', room: this.room, why: m.why })
        this.ws?.close()
        return
      case 'doc':
        return this.receiveDoc(m)
      case 'param':
        if (this.waitingForPatch) return
        return this.remote(() => this.patch.perform(() => this.patch.setParam(m.id, m.name, m.value)))
      case 'cursor':
        if (this.waitingForPatch) return
        if (m.s && !this.patch.surfaces.some((s) => s.id === m.s)) return
        return this.remote(() => this.patch.setCursor(m.x, m.y, m.s))
    }
  }

  private receiveDoc(m: { id: string; base: string | null; doc: PatchDoc }) {
    const base = m.base ? this.docs.get(m.base) : undefined
    this.keep(m.id, m.doc)
    this.agreed = m.id
    // Our own document coming back: we have it already.
    if (m.id.startsWith(`${this.me}:`)) return
    // Each person keeps their own MIDI mappings.
    const midi = this.patch.doc.midi
    const doc: PatchDoc = { ...m.doc, midi }
    if (this.waitingForPatch) {
      this.waitingForPatch = false
      this.remote(() => this.patch.load(doc))
      this.history.reset()
      this.onJoined(doc)
      return
    }
    this.history.commit()
    // Only what the sender changed, on top of our patch; without its base, all of it.
    this.remote(() => (base ? applyDoc(this.patch, { ...base, midi }, doc, true) : applyDoc(this.patch, snapshot(this.patch), doc)))
    this.history.absorb()
  }

  private keep(id: string, doc: PatchDoc) {
    this.docs.set(id, doc)
    if (this.docs.size > KEEP_DOCS) this.docs.delete(this.docs.keys().next().value!)
  }

  private remote(fn: () => void) {
    this.applying = true
    try {
      fn()
    } finally {
      this.applying = false
    }
    this.lastStructure = structure(this.patch.doc)
  }

  private handle(e: PatchEvent) {
    if (this.applying || !this.connected || this.waitingForPatch) return
    if (e.kind === 'param') {
      if (e.auto) return // the morph surface: everyone morphs locally
      this.params.set(`${e.id}\u0000${e.name}`, { id: e.id, name: e.name, value: e.value })
      return this.scheduleFlush()
    }
    if (e.kind === 'presets') {
      const now = structure(this.patch.doc)
      if (now === this.lastStructure) {
        // Only a cursor moved.
        this.cursors.set('', { ...this.patch.doc.cursor })
        for (const s of this.patch.surfaces) this.cursors.set(s.id, { ...s.cursor, s: s.id })
        return this.scheduleFlush()
      }
    }
    // Anything else changes the document's structure: send all of it, soon.
    if (!this.docTimer) this.docTimer = window.setTimeout(() => this.sendDoc(), 60)
  }

  private scheduleFlush() {
    if (!this.flushTimer) this.flushTimer = window.setTimeout(() => this.flush(), 16)
  }

  private flush() {
    this.flushTimer = 0
    for (const p of this.params.values()) this.send({ t: 'param', ...p })
    this.params.clear()
    for (const c of this.cursors.values()) this.send({ t: 'cursor', ...c })
    this.cursors.clear()
  }

  private sendDoc() {
    clearTimeout(this.docTimer)
    this.docTimer = 0
    if (!this.connected || this.waitingForPatch) return
    // Parameter changes made before this document go first.
    this.flush()
    const doc = snapshot(this.patch)
    delete doc.midi
    const id = `${this.me}:${++this.seq}`
    this.keep(id, doc)
    this.lastStructure = structure(this.patch.doc)
    // `t` first: the relay recognises documents by how they start.
    this.send({ t: 'doc', id, base: this.agreed, doc })
  }
}

function snapshot(p: Patch): PatchDoc {
  const doc = p.serialize()
  return { ...doc, mods: doc.mods ?? [], midi: doc.midi ?? [], surfaces: doc.surfaces ?? [] }
}
