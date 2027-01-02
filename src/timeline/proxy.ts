import { useSyncExternalStore } from 'react'
import { isStill, type Clip } from './types'

/**
 * 360p proxies. Drive only serves the original file, so we make a small 360p copy in the browser
 * (WebCodecs via mediabunny), save it in this browser's private storage (OPFS), and play that instead.
 * One conversion runs at a time so players keep the bandwidth (load balancing).
 */
export type ProxyState = { status: 'queued' | 'working' | 'done' | 'error'; progress: number; error?: string }
type Store = { byKey: Record<string, ProxyState>; useProxies: boolean; supported: boolean }

const PREF = 'draftmaker:useProxies'
let store: Store = {
  byKey: {},
  useProxies: localStorage.getItem(PREF) !== 'false',
  supported: typeof window !== 'undefined' && 'VideoEncoder' in window && !!navigator.storage?.getDirectory,
}
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())
const set = (key: string, s: ProxyState | null) => {
  const byKey = { ...store.byKey }
  if (s) byKey[key] = s; else delete byKey[key]
  store = { ...store, byKey }; emit()
}
export const useProxies = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f) } }, () => store)
export const getProxyState = () => store
/** Formats browsers can't open at all (so no preview and no 360p copy), e.g. DVD .VOB files (MPEG-2). */
export const unplayable = (c?: { name?: string; mime?: string }) =>
  !!c && (/\.(vob|mpg|mpeg|m2v|m2p|avi|wmv|flv)$/i.test(c.name ?? '') || /mp2p|mpeg2|x-msvideo|x-ms-wmv|x-flv/i.test(c.mime ?? ''))
export const proxyKey = (c: Clip) =>
  isStill(c) ? null : c.origin === 'drive' ? c.driveId || null : c.origin === 'local' || c.origin === 'url' ? `${c.origin}-${c.id}` : null

/** Queue a 360p copy for every clip that doesn't have one yet (failed ones are left alone). */
/** Files above this size are never converted automatically: the browser would have to download all of it. */
export const AUTO_MAX = 1024 ** 3
export const autoOk = (c: Clip) => !(c.size && c.size > AUTO_MAX)

export async function autoProxies(clips: Clip[], src: (c: Clip) => string | null) {
  await ensureProxies() // don't rebuild copies that are already saved
  if (!store.useProxies || !store.supported) return
  for (const c of clips) {
    const k = proxyKey(c)
    if (!k || store.byKey[k] || !autoOk(c) || !src(c)) continue
    requestProxy(c, () => src(c))
  }
}
export function setUseProxies(on: boolean) { localStorage.setItem(PREF, String(on)); store = { ...store, useProxies: on }; emit() }

/* ---------- OPFS cache ---------- */
const urls = new Map<string, string>()
let dirP: Promise<FileSystemDirectoryHandle> | null = null
const dir = () => (dirP ??= navigator.storage.getDirectory().then((r) => r.getDirectoryHandle('proxies-360', { create: true })))
const fileName = (key: string) => `${key}.mp4`

/** Load the list of proxies already made in this browser. */
export async function initProxies() {
  if (!store.supported) return
  try {
    const d = await dir()
    for await (const [name, h] of (d as any).entries() as AsyncIterable<[string, FileSystemHandle]>) {
      if (!name.endsWith('.mp4') || h.kind !== 'file') continue
      const f = await (h as FileSystemFileHandle).getFile()
      if (f.size < 1024) continue
      const key = name.slice(0, -4)
      urls.set(key, URL.createObjectURL(f))
      store.byKey[key] = { status: 'done', progress: 1 }
    }
    store = { ...store, byKey: { ...store.byKey } }; emit()
  } catch { /* private storage unavailable */ }
}

/** Playable URL of the 360p proxy, if one exists and proxies are on. */
export function proxyUrl(c: Clip | undefined): string | null {
  if (!c || !store.useProxies) return null
  const k = proxyKey(c)
  return k ? urls.get(k) ?? null : null
}

/* ---------- Queue (one job at a time) ---------- */
const queue: { key: string; src: () => string | null }[] = []
let running = false
const retried = new Set<string>()
let cancelCurrent: (() => Promise<void>) | null = null

export function requestProxy(c: Clip, src: () => string | null, front = false) {
  const k = proxyKey(c)
  if (!k || !store.supported || urls.has(k) || store.byKey[k]?.status === 'working') return
  if (unplayable(c)) { if (store.byKey[k]?.status !== 'error') set(k, { status: 'error', progress: 0, error: 'This format (e.g. DVD .VOB / MPEG-2) can’t be opened in a browser. Convert it to MP4 first.' }); return }
  const i = queue.findIndex((q) => q.key === k)
  if (i >= 0) { if (!front) return; queue.splice(i, 1) }
  front ? queue.unshift({ key: k, src }) : queue.push({ key: k, src })
  set(k, { status: 'queued', progress: 0 })
  pump()
}

export function cancelAllProxies() {
  for (const q of queue.splice(0)) set(q.key, null)
  cancelCurrent?.()
}

async function pump() {
  if (running) return
  const job = queue.shift()
  if (!job) return
  running = true
  try { await convert(job.key, job.src) } finally { running = false; pump() }
}

let watchdog: ReturnType<typeof setInterval> | undefined
let stalledOut = false

async function convert(key: string, src: () => string | null) {
  const url = src()
  if (!url) { set(key, { status: 'error', progress: 0, error: 'Not playable yet (API key / sign-in)' }); return }
  set(key, { status: 'working', progress: 0 })
  const d = await dir()
  const tmp = `${key}.part`
  let writable: FileSystemWritableFileStream | null = null
  try {
    const mb = await import('mediabunny')
    const fh = await d.getFileHandle(tmp, { create: true })
    writable = await fh.createWritable()
    const input = new mb.Input({ source: new mb.UrlSource(url), formats: mb.ALL_FORMATS })
    const output = new mb.Output({
      format: new mb.Mp4OutputFormat({ fastStart: false }),
      target: new mb.StreamTarget(writable as unknown as WritableStream<any>, { chunked: true }),
    })
    const conv = await Promise.race([
      mb.Conversion.init({ input, output, video: { height: 360, codec: 'avc', bitrate: 700_000 }, audio: { bitrate: 96_000 } }),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('Timed out reading the file from Drive')), 90_000)),
    ])
    if (!conv.isValid) throw new Error('This file can’t be converted in the browser')
    cancelCurrent = () => conv.cancel()
    let last = 0, lastAt = Date.now()
    conv.onProgress = (p) => { lastAt = Date.now(); if (p - last > 0.01 || p === 1) { last = p; set(key, { status: 'working', progress: p }) } }
    // Watchdog: a copy that makes no progress for 2 minutes is dropped so the rest of the queue keeps moving
    watchdog = setInterval(() => { if (Date.now() - lastAt > 120_000) { stalledOut = true; conv.cancel() } }, 10_000)
    await conv.execute()
    writable = null // closed by the target on finalize
    await d.removeEntry(fileName(key)).catch(() => {})
    await (fh as any).move?.(fileName(key))
    const finalHandle = (fh as any).move ? fh : await copyTo(d, fh, fileName(key))
    const f = await finalHandle.getFile()
    urls.set(key, URL.createObjectURL(f))
    set(key, { status: 'done', progress: 1 })
  } catch (e) {
    try { await writable?.abort() } catch { /* ignore */ }
    await d.removeEntry(tmp).catch(() => {})
    const msg = (e as Error)?.message || String(e)
    if (stalledOut) set(key, { status: 'error', progress: 0, error: 'The 360p copy stopped making progress (slow or blocked download). Select the clip to try again.' })
    else if (/cancel/i.test(msg)) set(key, null)
    else {
      set(key, { status: 'error', progress: 0, error: friendly(msg) })
      // Drive's quota errors are often short-lived: retry once, 90 s later, at the back of the queue
      if (/quota|403|429/i.test(msg) && !retried.has(key)) {
        retried.add(key)
        setTimeout(() => {
          if (urls.has(key) || queue.some((q) => q.key === key)) return
          queue.push({ key, src }); set(key, { status: 'queued', progress: 0 }); pump()
        }, 90_000)
      }
    }
  } finally { cancelCurrent = null; clearInterval(watchdog); stalledOut = false }
}

async function copyTo(d: FileSystemDirectoryHandle, from: FileSystemFileHandle, name: string) {
  const to = await d.getFileHandle(name, { create: true })
  const w = await to.createWritable()
  await (await from.getFile()).stream().pipeTo(w)
  await d.removeEntry(from.name).catch(() => {})
  return to
}

/** Remove every proxy from this browser. */
export async function clearProxies() {
  cancelAllProxies()
  const d = await dir()
  for (const k of [...urls.keys()]) { URL.revokeObjectURL(urls.get(k)!); urls.delete(k); await d.removeEntry(fileName(k)).catch(() => {}) }
  store = { ...store, byKey: {} }; emit()
}

let inited: Promise<void> | null = null
export function ensureProxies() { return (inited ??= initProxies()) }

/** Plain-language version of Drive / conversion errors. */
export function friendly(msg: string) {
  if (/quota|403/i.test(msg)) return 'Google’s download limit for this file was reached (Drive limits public-link downloads). It resets within 24 h; signing in with Google avoids it.'
  if (/404/.test(msg)) return 'File not found: check the folder is shared as “Anyone with the link”.'
  return msg
}

/** Ask the service worker why a Drive file failed to load. */
export async function driveError(url: string): Promise<string | null> {
  if (!url.startsWith('/drive-media/') && !url.includes('/drive-media/')) return null
  try {
    const r = await fetch(url, { headers: { Range: 'bytes=0-0' } })
    if (r.ok) { r.body?.cancel(); return null }
    return friendly(decodeURIComponent(r.headers.get('X-Drive-Error') || String(r.status)))
  } catch { return null }
}
