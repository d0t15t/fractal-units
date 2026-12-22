// The Looper's file picker. Choosing a file stores it in the browser's sample
// store and puts a reference in the patch; the engines follow that change and
// decode it, reporting their progress back here.

import type { Patch } from '../model/patch'
import { onSampleStatus, putSample, sampleStatus, type SampleStatus } from '../engine/samples'

export function mountSamplePicker(host: HTMLElement, patch: Patch, id: string, toast: (msg: string) => void) {
  const pick = document.createElement('label')
  pick.className = 'file'
  const label = pick.appendChild(document.createElement('span'))
  const input = pick.appendChild(document.createElement('input'))
  input.type = 'file'
  input.accept = 'audio/*'

  const show = (status: SampleStatus = sampleStatus(id)) => {
    const name = patch.getNode(id)?.sample?.name
    label.title = ''
    if (status === 'decoding') label.textContent = 'decoding…'
    else if (status === 'error') label.textContent = 'could not decode file'
    else if (status === 'missing') {
      label.textContent = `missing: ${name ?? 'audio'}`
      label.title = 'This audio isn’t stored in this browser. Load the file again.'
    } else label.textContent = name ?? 'load audio…'
    pick.classList.toggle('problem', status === 'missing' || status === 'error')
  }

  input.onchange = async () => {
    const f = input.files?.[0]
    input.value = ''
    if (!f) return
    label.textContent = 'storing…'
    try {
      patch.setSample(id, await putSample(f, f.name))
    } catch (err) {
      console.error(err)
      toast('Couldn’t store that file in this browser (private window, or out of space?).')
      show()
    }
  }

  const offStatus = onSampleStatus((which, s) => which === id && show(s))
  const offPatch = patch.on((e) => {
    if (e.kind === 'sample' && e.id === id) show()
    if (e.kind === 'nodeRemoved' && e.id === id) {
      offStatus()
      offPatch()
    }
  })
  host.prepend(pick)
  show()
}
