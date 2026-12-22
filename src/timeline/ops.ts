import { clipEnd, scriptDur, type TimelineData, type TLClip, type TLMg, type TLRef, type TLScript, type TLSfx } from './types'

const uid = () => crypto.randomUUID()
type Item = { id: string; start: number; len: number }

/**
 * Place an item at `start` on a track without overlaps:
 * if it lands inside an item it goes right after it, and later items ripple right.
 */
function place<T extends { id: string; start: number }>(items: T[], item: T, len: (x: T) => number): T[] {
  const others = items.filter((x) => x.id !== item.id).sort((a, b) => a.start - b.start)
  let start = Math.max(0, item.start)
  for (const o of others) {
    const oEnd = o.start + len(o)
    if (start > o.start && start < oEnd) { start = oEnd; break }
  }
  const placed = { ...item, start }
  const end = start + len(placed)
  let push = 0
  const out = others.map((o) => {
    if (o.start < start) return o
    const shift = Math.max(push, end - o.start)
    if (shift <= 1e-6) return o
    push = shift
    return { ...o, start: o.start + shift }
  })
  return [...out, placed].sort((a, b) => a.start - b.start)
}

const vLen = (c: TLClip) => c.out - c.in
const sLen = (s: TLScript) => s.dur

export const trackEnd = (items: Item[]) => Math.max(0, ...items.map((i) => i.start + i.len))

export function insertClip(d: TimelineData, clipId: string, inT: number, outT: number, start?: number): TimelineData {
  const s = start ?? Math.max(0, ...d.video.map(clipEnd))
  return { ...d, video: place(d.video, { id: uid(), clipId, in: inT, out: outT, start: s }, vLen) }
}

export function insertScript(d: TimelineData, text: string, start?: number): TimelineData {
  const s = start ?? Math.max(0, ...d.script.map((x) => x.start + x.dur))
  return { ...d, script: place(d.script, { id: uid(), text: text.trim(), start: s, dur: scriptDur(text) }, sLen) }
}

export const moveVideo = (d: TimelineData, c: TLClip) => ({ ...d, video: place(d.video, c, vLen) })
export const moveScript = (d: TimelineData, s: TLScript) => ({ ...d, script: place(d.script, s, sLen) })
export const moveRef = (d: TimelineData, r: TLRef) => ({ ...d, refs: place(d.refs, r, (x) => x.dur) })

export function insertRef(d: TimelineData, r: Omit<TLRef, 'id' | 'start'>, start: number): TimelineData {
  return { ...d, refs: place(d.refs, { ...r, id: uid(), start }, (x) => x.dur) }
}

/* ---------- Planning tracks (MG + sound) ----------
 * Unlike A-roll/script, planning items may overlap (a music bed under a hit, a lower third over a map),
 * so they are never rippled when placed; the panel stacks overlapping items in sub-rows. */
export function insertMg(d: TimelineData, start: number, fields: Partial<Omit<TLMg, 'id' | 'start'>> = {}): { data: TimelineData; id: string } {
  const item: TLMg = { id: uid(), start: Math.max(0, start), dur: 4, type: 'Title / Lower third', text: '', notes: '', ...fields }
  return { data: { ...d, mg: [...(d.mg ?? []), item].sort((a, b) => a.start - b.start) }, id: item.id }
}
export function insertSfx(d: TimelineData, start: number, fields: Partial<Omit<TLSfx, 'id' | 'start'>> = {}): { data: TimelineData; id: string } {
  const item: TLSfx = { id: uid(), start: Math.max(0, start), dur: 2, kind: 'SFX', desc: '', notes: '', ...fields }
  return { data: { ...d, sfx: [...(d.sfx ?? []), item].sort((a, b) => a.start - b.start) }, id: item.id }
}
export const updateMg = (d: TimelineData, id: string, patch: Partial<TLMg>): TimelineData =>
  ({ ...d, mg: (d.mg ?? []).map((x) => (x.id === id ? { ...x, ...patch } : x)) })
export const updateSfx = (d: TimelineData, id: string, patch: Partial<TLSfx>): TimelineData =>
  ({ ...d, sfx: (d.sfx ?? []).map((x) => (x.id === id ? { ...x, ...patch } : x)) })

/** Row index per item so overlapping items can be drawn stacked in one lane. */
export function stackRows<T extends { id: string; start: number; dur: number }>(items: T[]): { row: Map<string, number>; rows: number } {
  const ends: number[] = []
  const row = new Map<string, number>()
  for (const x of [...items].sort((a, b) => a.start - b.start || b.dur - a.dur)) {
    let r = ends.findIndex((e) => e <= x.start + 1e-6)
    if (r < 0) { r = ends.length; ends.push(0) }
    ends[r] = x.start + x.dur
    row.set(x.id, r)
  }
  return { row, rows: Math.max(1, ends.length) }
}

/** Remove gaps on the A-roll, script and refs tracks (MG/sound plans keep their positions). */
export function closeGaps(d: TimelineData): TimelineData {
  let t = 0
  const video = [...d.video].sort((a, b) => a.start - b.start).map((c) => { const n = { ...c, start: t }; t += vLen(c); return n })
  t = 0
  const script = [...d.script].sort((a, b) => a.start - b.start).map((s) => { const n = { ...s, start: t }; t += s.dur; return n })
  t = 0
  const refs = [...d.refs].sort((a, b) => a.start - b.start).map((s) => { const n = { ...s, start: t }; t += s.dur; return n })
  return { ...d, video, script, refs }
}

/** Snap time `t` to nearby edges (within `tol` seconds). */
export function snap(t: number, edges: number[], tol: number) {
  let best = t, dist = tol
  for (const e of edges) if (Math.abs(e - t) < dist) { dist = Math.abs(e - t); best = e }
  return best
}

export const edgesOf = (d: TimelineData, exceptId?: string, playhead?: number) => [
  0,
  ...(playhead !== undefined ? [playhead] : []),
  ...d.video.filter((c) => c.id !== exceptId).flatMap((c) => [c.start, clipEnd(c)]),
  ...d.script.filter((s) => s.id !== exceptId).flatMap((s) => [s.start, s.start + s.dur]),
  ...d.refs.filter((s) => s.id !== exceptId).flatMap((s) => [s.start, s.start + s.dur]),
  ...(d.mg ?? []).filter((s) => s.id !== exceptId).flatMap((s) => [s.start, s.start + s.dur]),
  ...(d.sfx ?? []).filter((s) => s.id !== exceptId).flatMap((s) => [s.start, s.start + s.dur]),
]

/* ---------- Editing ---------- */
const MIN = 0.05

/** Razor: split items at time t. Only items in `ids` (or every item under t when ids is empty). */
export function splitAt(d: TimelineData, t: number, ids?: Set<string>): TimelineData {
  const hit = (id: string) => !ids || ids.size === 0 || ids.has(id)
  const video = d.video.flatMap((c) => {
    if (!hit(c.id) || t <= c.start + MIN || t >= clipEnd(c) - MIN) return [c]
    const cut = c.in + (t - c.start)
    return [{ ...c, out: cut }, { ...c, id: uid(), start: t, in: cut }]
  })
  const cutDur = <T extends { id: string; start: number; dur: number }>(s: T): T[] => {
    if (!hit(s.id) || t <= s.start + MIN || t >= s.start + s.dur - MIN) return [s]
    return [{ ...s, dur: t - s.start }, { ...s, id: uid(), start: t, dur: s.start + s.dur - t }]
  }
  return { ...d, video, script: d.script.flatMap(cutDur), refs: d.refs.flatMap(cutDur), mg: (d.mg ?? []).flatMap(cutDur), sfx: (d.sfx ?? []).flatMap(cutDur) }
}

/** Delete items; with ripple, later items on the same track slide left to fill the hole. */
export function removeItems(d: TimelineData, ids: Set<string>, ripple: boolean): TimelineData {
  const shiftFor = <T extends { id: string; start: number }>(items: T[], len: (x: T) => number) => {
    const gone = items.filter((x) => ids.has(x.id))
    return items.filter((x) => !ids.has(x.id)).map((x) => {
      if (!ripple) return x
      const shift = gone.filter((g) => g.start < x.start).reduce((a, g) => a + len(g), 0)
      return shift ? { ...x, start: Math.max(0, x.start - shift) } : x
    })
  }
  return {
    ...d, video: shiftFor(d.video, (c) => c.out - c.in), script: shiftFor(d.script, (s) => s.dur), refs: shiftFor(d.refs, (s) => s.dur),
    mg: shiftFor(d.mg ?? [], (s) => s.dur), sfx: shiftFor(d.sfx ?? [], (s) => s.dur),
  }
}

export interface ClipBoard { video: TLClip[]; script: TLScript[]; refs: TLRef[]; mg?: TLMg[]; sfx?: TLSfx[] }
/** Copy items, stored relative to the earliest one. */
export function copyItems(d: TimelineData, ids: Set<string>): ClipBoard | null {
  const v = d.video.filter((x) => ids.has(x.id)), s = d.script.filter((x) => ids.has(x.id)), r = d.refs.filter((x) => ids.has(x.id))
  const m = (d.mg ?? []).filter((x) => ids.has(x.id)), a = (d.sfx ?? []).filter((x) => ids.has(x.id))
  if (!v.length && !s.length && !r.length && !m.length && !a.length) return null
  const t0 = Math.min(...[...v, ...s, ...r, ...m, ...a].map((x) => x.start))
  const rel = <T extends { start: number }>(xs: T[]) => xs.map((x) => ({ ...x, start: x.start - t0 }))
  return { video: rel(v), script: rel(s), refs: rel(r), mg: rel(m), sfx: rel(a) }
}
/** Paste (insert + ripple) at time t. Returns the new data and the pasted ids. */
export function pasteAt(d: TimelineData, cb: ClipBoard, t: number): { data: TimelineData; ids: string[] } {
  const ids: string[] = []
  let out = d
  for (const c of [...cb.video].sort((a, b) => a.start - b.start)) { const n = { ...c, id: uid(), start: t + c.start }; ids.push(n.id); out = { ...out, video: place(out.video, n, vLen) } }
  for (const s of [...cb.script].sort((a, b) => a.start - b.start)) { const n = { ...s, id: uid(), start: t + s.start }; ids.push(n.id); out = { ...out, script: place(out.script, n, sLen) } }
  for (const s of [...(cb.refs ?? [])].sort((a, b) => a.start - b.start)) { const n = { ...s, id: uid(), start: t + s.start }; ids.push(n.id); out = { ...out, refs: place(out.refs, n, (x) => x.dur) } }
  // planning items may overlap: no ripple
  const mg = (cb.mg ?? []).map((s) => ({ ...s, id: uid(), start: t + s.start }))
  const sfx = (cb.sfx ?? []).map((s) => ({ ...s, id: uid(), start: t + s.start }))
  if (mg.length) out = { ...out, mg: [...(out.mg ?? []), ...mg].sort((a, b) => a.start - b.start) }
  if (sfx.length) out = { ...out, sfx: [...(out.sfx ?? []), ...sfx].sort((a, b) => a.start - b.start) }
  ids.push(...mg.map((x) => x.id), ...sfx.map((x) => x.id))
  return { data: out, ids }
}

/** Ripple trim (Q / W): cut the A-roll clip under t from its start (or to its end) and close the gap. */
export function rippleTrim(d: TimelineData, t: number, side: 'start' | 'end'): { data: TimelineData; playhead: number } {
  const c = d.video.find((x) => t > x.start + MIN && t < clipEnd(x) - MIN)
  if (!c) return { data: d, playhead: t }
  const removed = side === 'start' ? t - c.start : clipEnd(c) - t
  const video = d.video.map((x) => {
    if (x.id === c.id) return side === 'start' ? { ...x, in: x.in + removed } : { ...x, out: x.out - removed }
    return x.start > c.start ? { ...x, start: x.start - removed } : x
  })
  return { data: { ...d, video }, playhead: side === 'start' ? c.start : t }
}

/** Every cut point on the timeline, sorted. */
export const editPoints = (d: TimelineData) =>
  [...new Set([0, ...d.video.flatMap((c) => [c.start, clipEnd(c)]), ...d.script.flatMap((s) => [s.start, s.start + s.dur]), ...d.refs.flatMap((s) => [s.start, s.start + s.dur]),
    ...(d.mg ?? []).flatMap((s) => [s.start, s.start + s.dur]), ...(d.sfx ?? []).flatMap((s) => [s.start, s.start + s.dur])])].sort((a, b) => a - b)
