// Patch links: a whole patch packed into the URL fragment, so a link opens
// that exact patch with no server involved. The fragment never reaches the
// web server, so shared patches stay between the people who have the link.
//
// Format: #p=1.<base64url of deflate-raw compressed JSON>

import type { PatchDoc } from './patch'

const PREFIX = 'p=1.'

/** Numbers rounded to 5 decimals: plenty for params, and links stay short. */
const compact = (_key: string, v: unknown) => (typeof v === 'number' ? Math.round(v * 1e5) / 1e5 : v)

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Blob([bytes as BlobPart]).stream().pipeThrough(stream)
  return new Uint8Array(await new Response(out).arrayBuffer())
}

function toBase64Url(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(s: string): Uint8Array {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(b, (c) => c.charCodeAt(0))
}

/** The fragment (without '#') that encodes `doc`. */
export async function encodePatch(doc: PatchDoc): Promise<string> {
  const json = new TextEncoder().encode(JSON.stringify(doc, compact))
  return PREFIX + toBase64Url(await pipe(json, new CompressionStream('deflate-raw')))
}

/** Whether a location hash looks like a patch link. */
export function isPatchHash(hash: string): boolean {
  return hash.replace(/^#/, '').startsWith(PREFIX)
}

/** Decode a location hash made by `encodePatch`. Throws if it isn't one. */
export async function decodePatch(hash: string): Promise<PatchDoc> {
  const h = hash.replace(/^#/, '')
  if (!h.startsWith(PREFIX)) throw new Error('not a patch link')
  const json = await pipe(fromBase64Url(h.slice(PREFIX.length)), new DecompressionStream('deflate-raw'))
  const doc = JSON.parse(new TextDecoder().decode(json)) as PatchDoc
  if (!doc || !Array.isArray(doc.nodes)) throw new Error('the link holds no patch')
  return doc
}
