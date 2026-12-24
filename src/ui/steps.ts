// The step sequencer's grid (#41): one column per step, a bar for the step's
// value (drag up and down, or across several steps to paint) and a square
// for whether it plays (click). Steps past the sequence's length are dimmed;
// in Euclidean mode the squares show the computed rhythm and can't be
// clicked. The playing step is lit from telemetry by `visuals.ts`.
//
// Every edit goes through `patch.setParam`, so steps are saved, undone,
// shared and morphed like any other parameter.

import type { Patch, PatchNode } from '../model/patch'
import { STEP_INDEX } from '../model/specs'

/** Whether step `i` (0-based) of a Euclidean rhythm is on; matches `euclid_on` in rhythm.rs. */
export function euclidOn(i: number, length: number, hits: number, rotate: number): boolean {
  if (length <= 0 || hits <= 0) return false
  const h = Math.min(hits, length)
  const j = (i + length - (rotate % length)) % length
  return (j * h) % length < h
}

export interface StepGrid {
  /** Call when one of the node's params changed (from anywhere). */
  update(name: string, value: number): void
  /** Light the playing step (-1: none). */
  play(step: number): void
}

export function mountSteps(host: HTMLElement, patch: Patch, node: PatchNode): StepGrid {
  const id = node.id
  const p = () => patch.doc.nodes.find((n) => n.id === id)?.params ?? node.params
  const grid = document.createElement('div')
  grid.className = 'steps'
  grid.title = 'Drag the bars to set each step’s value; click a square to turn the step on or off'
  host.append(grid)

  const cols = STEP_INDEX.map((i) => {
    const col = grid.appendChild(document.createElement('div'))
    col.className = 'step'
    col.dataset.step = String(i - 1)
    const bar = col.appendChild(document.createElement('div'))
    bar.className = 'bar'
    const fill = bar.appendChild(document.createElement('i'))
    const gate = col.appendChild(document.createElement('button'))
    gate.className = 'gate'
    gate.type = 'button'
    gate.setAttribute('aria-label', `step ${i}`)
    gate.onclick = () => {
      if (p().mode === 1) return
      patch.setParam(id, `g${i}`, p()[`g${i}`] >= 0.5 ? 0 : 1)
    }
    return { col, bar, fill, gate }
  })

  // Values: press on a bar and drag; moving sideways paints the steps you cross.
  grid.addEventListener('pointerdown', (ev) => {
    const bar = (ev.target as HTMLElement).closest('.bar')
    if (!bar) return
    ev.preventDefault()
    grid.setPointerCapture(ev.pointerId)
    // The last step set, so a fast drag also fills the steps it skipped over.
    let last: { k: number; v: number } | null = null
    const put = (k: number, v: number) => {
      if (p()[`v${k + 1}`] !== v) patch.setParam(id, `v${k + 1}`, v)
    }
    const set = (e: PointerEvent) => {
      const first = cols[0].bar.getBoundingClientRect()
      const end = cols[cols.length - 1].bar.getBoundingClientRect()
      const x = Math.min(end.right - 1, Math.max(first.left, e.clientX))
      const k = cols.findIndex(({ bar }) => x < bar.getBoundingClientRect().right + 1)
      if (k < 0) return
      const v = Math.round(Math.min(1, Math.max(0, (first.bottom - e.clientY) / first.height)) * 100) / 100
      if (last && Math.abs(k - last.k) > 1) {
        const dir = Math.sign(k - last.k)
        for (let j = last.k + dir; j !== k; j += dir) put(j, Math.round((last.v + ((v - last.v) * (j - last.k)) / (k - last.k)) * 100) / 100)
      }
      put(k, v)
      last = { k, v }
    }
    set(ev)
    const up = () => {
      grid.removeEventListener('pointermove', set)
      grid.removeEventListener('pointerup', up)
      grid.removeEventListener('pointercancel', up)
    }
    grid.addEventListener('pointermove', set)
    grid.addEventListener('pointerup', up)
    grid.addEventListener('pointercancel', up)
  })

  const drawGates = () => {
    const q = p()
    const length = (q.length ?? 15) + 1
    const euclid = q.mode === 1
    grid.classList.toggle('euclid', euclid)
    cols.forEach(({ col, gate }, k) => {
      col.classList.toggle('off', k >= length)
      const on = euclid ? euclidOn(k, length, q.hits ?? 0, q.rotate ?? 0) : (q[`g${k + 1}`] ?? 0) >= 0.5
      gate.classList.toggle('on', k < length && on)
    })
  }
  const drawValue = (k: number) => {
    cols[k].fill.style.height = `${Math.round((p()[`v${k + 1}`] ?? 0) * 100)}%`
  }
  cols.forEach((_, k) => drawValue(k))
  drawGates()

  let playing = -1
  return {
    update(name, _value) {
      const m = /^v(\d+)$/.exec(name)
      if (m) drawValue(Number(m[1]) - 1)
      else drawGates()
    },
    play(step) {
      if (step === playing) return
      cols[playing]?.col.classList.remove('now')
      playing = step
      cols[step]?.col.classList.add('now')
    },
  }
}
