// What differs between the browser and the Mac app (Tauri): saving files,
// opening links, and the address that share links point at. Everything
// else runs the same in both.

import { invoke } from '@tauri-apps/api/core'

/** True inside the Mac app. */
export const IN_APP = '__TAURI_INTERNALS__' in window

/** The public web app, which share links and embeds open from inside the Mac app. */
const SITE = 'https://d0t15t.github.io/fractal-units/'

/** The address of this web app, for share links and embeds (the public site when in the Mac app). */
export function appUrl(): string {
  return IN_APP ? SITE : `${location.origin}${location.pathname}`
}

/**
 * Save a file: a download in the browser, the save panel in the Mac app.
 * Returns false if the user cancelled the save panel.
 */
export async function saveFile(name: string, blob: Blob): Promise<boolean> {
  if (IN_APP) {
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const path = await invoke<string | null>('save_file', bytes, { headers: { 'x-file-name': encodeURIComponent(name) } })
    return path !== null
  }
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
  return true
}

/** Open a web page: a new tab in the browser, the default browser from the Mac app. */
export function openExternal(url: string) {
  if (IN_APP) void invoke('open_url', { url })
  else window.open(url, '_blank', 'noopener')
}
