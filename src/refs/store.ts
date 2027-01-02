import { useEffect, useSyncExternalStore } from 'react'
import { supabase } from '../lib/store'
import { parseDriveLink } from '../timeline/drive'
import type { Clip, TimelineData } from '../timeline/types'

/** A reference point: a playable clip (or part of one) with tags and notes. */
export interface Ref {
  id: string
  title: string
  category: string
  tags: string[]
  notes: string
  source: 'youtube' | 'drive' | 'upload' | 'url'
  url: string
  drive_id?: string | null
  resource_key?: string | null
  storage_path?: string | null
  start_sec: number
  end_sec?: number | null
  created_at: string
}

/** Drag payload for dropping a reference onto the timeline. */
export const DND_REF = 'application/x-draft-ref'

const TABLE = 'reference_clips'
const BUCKET = 'references'
const LS = 'draftmaker:refs'

type State = { refs: Ref[]; loaded: boolean; error: string; focus: { id: string; n: number } | null }
let state: State = { refs: [], loaded: false, error: '', focus: null }
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f) } }
const set = (p: Partial<State>) => { state = { ...state, ...p }; emit() }
const saveLocal = () => { if (!supabase) localStorage.setItem(LS, JSON.stringify(state.refs)) }

let loading: Promise<void> | null = null
export function loadRefs(force = false) {
  if (loading && !force) return loading
  loading = (async () => {
    try {
      if (supabase) {
        const { data, error } = await supabase.from(TABLE).select('*').order('created_at', { ascending: false })
        if (error) throw error
        set({ refs: (data ?? []) as Ref[], loaded: true, error: '' })
      } else set({ refs: JSON.parse(localStorage.getItem(LS) || '[]'), loaded: true })
    } catch (e) { set({ loaded: true, error: (e as Error).message }) }
  })()
  return loading
}

/** Open a reference in the References panel (e.g. when its block on the timeline is clicked). */
export function focusRef(id: string) {
  set({ focus: { id, n: (state.focus?.n ?? 0) + 1 } })
  window.dispatchEvent(new CustomEvent('draftmaker:show-panel', { detail: 'refs' }))
}

export function useRefs() {
  useEffect(() => { loadRefs() }, [])
  return useSyncExternalStore(subscribe, () => state)
}

export async function saveRef(r: Ref) {
  const row = { ...r, tags: normTags(r.tags), updated_at: new Date().toISOString() }
  if (supabase) {
    const { error } = await supabase.from(TABLE).upsert(row)
    if (error) throw error
  }
  const rest = state.refs.filter((x) => x.id !== r.id)
  set({ refs: [row, ...rest] })
  saveLocal()
}

export async function deleteRef(r: Ref) {
  if (supabase) {
    const { error } = await supabase.from(TABLE).delete().eq('id', r.id)
    if (error) throw error
    if (r.storage_path) await supabase.storage.from(BUCKET).remove([r.storage_path])
  }
  set({ refs: state.refs.filter((x) => x.id !== r.id) })
  saveLocal()
}

/** Upload a video file; returns its public URL and storage path. */
export async function uploadFile(id: string, f: File): Promise<{ url: string; path: string }> {
  if (!supabase) throw new Error('Uploads need Supabase; paste a link instead')
  // A new path each time: replacing a file needs more rights than the site has
  const path = `${id}/${Date.now()}-${f.name.replace(/[^\w.-]+/g, '_')}`
  const { error } = await supabase.storage.from(BUCKET).upload(path, f, { contentType: f.type })
  if (error) throw new Error(error.message.includes('maximum') || error.message.includes('size') ? 'File too large (Supabase free plan allows up to 50 MB)' : error.message)
  return { url: supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl, path }
}

export const normTags = (t: string[]) => [...new Set(t.map((x) => x.trim().toLowerCase()).filter(Boolean))]

/* ---------- Links ---------- */
export function youtubeId(url: string): string | null {
  const m = url.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/))([\w-]{11})/)
  return m ? m[1] : null
}
/** Seconds from a ?t= / &start= param (e.g. 95, 1m35s). */
export function linkStart(url: string): number {
  try {
    const u = new URL(url)
    const t = u.searchParams.get('t') ?? u.searchParams.get('start')
    if (!t) return 0
    if (/^\d+$/.test(t)) return Number(t)
    const m = t.match(/(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?/)
    return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : 0
  } catch { return 0 }
}
/** Work out what kind of link this is. */
export function classifyLink(url: string): Pick<Ref, 'source' | 'drive_id' | 'resource_key'> | null {
  if (youtubeId(url)) return { source: 'youtube' }
  if (/drive\.google\.com|docs\.google\.com/.test(url)) {
    const d = parseDriveLink(url)
    return d && d.kind === 'file' ? { source: 'drive', drive_id: d.id, resource_key: d.resourceKey ?? null } : null
  }
  if (/^https?:\/\//.test(url)) return { source: 'url' }
  return null
}

/** "1:23.5" / "83" / "1:02:03" → seconds. */
export function parseTime(s: string): number | null {
  const t = s.trim()
  if (!t) return null
  const parts = t.split(':').map(Number)
  if (parts.some((n) => !isFinite(n))) return null
  return parts.reduce((acc, n) => acc * 60 + n, 0)
}
export const fmtClock = (s: number) => {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60)
  return (h ? `${h}:${String(m).padStart(2, '0')}` : `${m}`) + ':' + String(sec).padStart(2, '0')
}

export function thumbOf(r: Ref): string | null {
  if (r.source === 'youtube') { const id = youtubeId(r.url); return id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : null }
  if (r.source === 'drive' && r.drive_id) return `https://drive.google.com/thumbnail?id=${r.drive_id}&sz=w320`
  return null
}

/** Free-text + tag filter. Every word must match title/category/notes/tags; every selected tag must be present. */
export function filterRefs(refs: Ref[], q: string, tags: string[]): Ref[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  return refs.filter((r) => {
    if (tags.some((t) => !r.tags.includes(t))) return false
    const hay = `${r.title} ${r.category} ${r.notes} ${r.tags.map((t) => '#' + t).join(' ')}`.toLowerCase()
    return words.every((w) => hay.includes(w.replace(/^#/, '')))
  })
}

/* ---------- Timeline ---------- */

/** YouTube can't be decoded by a <video> element, so only Drive / upload / URL refs go on the timeline. */
export const canTimeline = (r: Ref) => r.source !== 'youtube'

/** Find or add a footage-bin clip for this reference; returns the updated data and clip id. */
export function ensureRefClip(d: TimelineData, r: Ref): { data: TimelineData; clipId: string } {
  const have = d.clips.find((c) => c.refId === r.id)
  if (have) return { data: d, clipId: have.id }
  const c: Clip = r.source === 'drive'
    ? { id: crypto.randomUUID(), refId: r.id, name: r.title, origin: 'drive', driveId: r.drive_id ?? undefined, resourceKey: r.resource_key ?? undefined, folder: 'References' }
    : { id: crypto.randomUUID(), refId: r.id, name: r.title, origin: 'url', url: r.url, folder: 'References' }
  const th = thumbOf(r)
  if (th) c.thumb = th
  return { data: { ...d, clips: [...d.clips, c] }, clipId: c.id }
}

/** Range placed on the timeline: in/out of the ref, or 10 s when it has no out point. */
export const refRange = (r: Ref) => ({ in: r.start_sec, out: r.end_sec && r.end_sec > r.start_sec ? r.end_sec : r.start_sec + 10 })
