// The patch gallery: patches people sent in, as saved patch files in
// src/gallery/ (see src/gallery/README.md). They're bundled at build time
// and listed under "Gallery" in the examples menu.

import type { PatchDoc } from './patch'

export interface GalleryEntry {
  /** The file name without .json. */
  id: string
  title: string
  author: string
  doc: PatchDoc
}

const files = import.meta.glob<PatchDoc>('../gallery/*.json', { eager: true, import: 'default' })

export const GALLERY: GalleryEntry[] = Object.entries(files)
  .map(([path, doc]) => {
    const id = path.split('/').pop()!.replace(/\.json$/, '')
    return { id, doc, title: doc.meta?.title ?? id, author: doc.meta?.author ?? 'anonymous' }
  })
  .filter((e) => Array.isArray(e.doc.nodes) && e.doc.nodes.length > 0)
  .sort((a, b) => a.title.localeCompare(b.title))

/** The GitHub issue form for sending a patch in, filled in with its link. */
export function gallerySubmitUrl(link: string, title: string): string {
  const q = new URLSearchParams({ template: 'gallery-patch.yml', title: `Gallery: ${title}`, link, 'patch-title': title })
  return `https://github.com/d0t15t/fractal-units/issues/new?${q}`
}
