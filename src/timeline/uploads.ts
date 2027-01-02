import { useEffect, useSyncExternalStore } from 'react'
import { hasLocalUrl, setLocalUrl } from './drive'
import type { Clip } from './types'

/**
 * Uploaded videos and images are copied into this browser's private storage (OPFS), so they still play after
 * a reload. They are not sent online: on another computer the same file has to be uploaded again.
 */
export type SaveState = { status: 'saving' | 'error'; progress: number; error?: string }
let store: { saving: Record<string, SaveState>; version: number } = { saving: {}, version: 0 }
const subs = new Set<() => void>()
const change = (id?: string, s?: SaveState | null) => {
  const saving = { ...store.saving }
  if (id) { if (s) saving[id] = s; else delete saving[id] }
  store = { saving, version: store.version + 1 }
  subs.forEach((f) => f())
}

let dirP: Promise<FileSystemDirectoryHandle> | null = null
const dir = () => (dirP ??= navigator.storage.getDirectory().then((r) => r.getDirectoryHandle('uploads', { create: true })))

let chain: Promise<unknown> = Promise.resolve()
const cancelled = new Set<string>()

/** Play the picked file right away and copy it into the browser's storage in the background, one file at a time. */
export function addUpload(clipId: string, file: File) {
  setLocalUrl(clipId, URL.createObjectURL(file))
  cancelled.delete(clipId)
  change(clipId, { status: 'saving', progress: 0 })
  chain = chain.then(() => copy(clipId, file))
}

async function copy(id: string, file: File) {
  const tmp = `${id}.part`
  let w: FileSystemWritableFileStream | null = null
  try {
    if (cancelled.has(id)) return change(id, null)
    navigator.storage.persist?.().catch(() => {}) // ask the browser not to clear it when disk space is low
    const { quota = Infinity, usage = 0 } = await navigator.storage.estimate()
    if (file.size > quota - usage) throw new DOMException('', 'QuotaExceededError')
    const d = await dir()
    const out = w = await (await d.getFileHandle(tmp, { create: true })).createWritable()
    const CHUNK = 16 * 1024 * 1024
    for (let at = 0; at < file.size; at += CHUNK) {
      if (cancelled.has(id)) { await out.abort(); w = null; await d.removeEntry(tmp).catch(() => {}); return change(id, null) }
      await out.write(await file.slice(at, at + CHUNK).arrayBuffer())
      change(id, { status: 'saving', progress: Math.min(1, (at + CHUNK) / file.size) })
    }
    await out.close(); w = null
    // Renamed only once complete, so a half-finished copy is never mistaken for a full one
    const h = await d.getFileHandle(tmp) as FileSystemFileHandle & { move?: (name: string) => Promise<void> }
    if (h.move) await h.move(id)
    else {
      const final = await (await d.getFileHandle(id, { create: true })).createWritable()
      await (await h.getFile()).stream().pipeTo(final)
      await d.removeEntry(tmp)
    }
    if (cancelled.has(id)) await d.removeEntry(id).catch(() => {})
    change(id, null)
  } catch (e) {
    await w?.abort().catch(() => {})
    await dir().then((d) => d.removeEntry(tmp)).catch(() => {})
    const full = (e as DOMException)?.name === 'QuotaExceededError'
    change(id, { status: 'error', progress: 0, error: full ? 'Not enough free space to keep this video. It plays until you reload the page.' : 'Could not keep this video in the browser. It plays until you reload the page.' })
  }
}

/** Delete an uploaded video from the browser's storage. */
export async function removeUpload(clipId: string) {
  cancelled.add(clipId)
  setLocalUrl(clipId, null)
  change(clipId, null)
  try { await (await dir()).removeEntry(clipId) } catch { /* was never saved here */ }
}

async function restore(clips: Clip[]) {
  const missing = clips.filter((c) => c.origin === 'local' && !hasLocalUrl(c.id))
  if (!missing.length) return
  let found = false
  try {
    const d = await dir()
    for (const c of missing) {
      try {
        const f = await (await d.getFileHandle(c.id)).getFile()
        if (hasLocalUrl(c.id) || cancelled.has(c.id)) continue
        setLocalUrl(c.id, URL.createObjectURL(c.mime ? f.slice(0, f.size, c.mime) : f)); found = true
      } catch { /* uploaded on another computer */ }
    }
  } catch { /* private storage unavailable */ }
  if (found) change()
}

/** Make saved uploads playable again after a reload, and follow the progress of new ones. */
export function useUploads(clips: Clip[]) {
  const ids = clips.filter((c) => c.origin === 'local').map((c) => c.id).join()
  useEffect(() => { restore(clips) }, [ids])
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f) } }, () => store)
}

window.addEventListener('beforeunload', (e) => { if (Object.values(store.saving).some((s) => s.status === 'saving')) e.preventDefault() })
