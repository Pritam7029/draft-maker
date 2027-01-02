import { clipEnd, isStill, scriptDur, type TimelineData, type TLClip, type TLRef, type TLScript } from './types'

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

/** Remove gaps on both tracks. */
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
  const script = d.script.flatMap((s) => cutDur(s).map((p) => (p.id === s.id ? p : { ...p, off: (s.off ?? 0) + (t - s.start) })))
  return { ...d, video: stillsFromZero(d, video), script, refs: d.refs.flatMap(cutDur) }
}

/** A still image has no moments to cut to, so its part always counts from 0. */
function stillsFromZero(d: TimelineData, video: TLClip[]): TLClip[] {
  const stills = new Set(d.clips.filter(isStill).map((c) => c.id))
  return video.map((v) => (v.in && stills.has(v.clipId) ? { ...v, in: 0, out: vLen(v) } : v))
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
  return { ...d, video: shiftFor(d.video, (c) => c.out - c.in), script: shiftFor(d.script, (s) => s.dur), refs: shiftFor(d.refs, (s) => s.dur) }
}

export interface ClipBoard { video: TLClip[]; script: TLScript[]; refs: TLRef[] }
/** Copy items, stored relative to the earliest one. */
export function copyItems(d: TimelineData, ids: Set<string>): ClipBoard | null {
  const v = d.video.filter((x) => ids.has(x.id)), s = d.script.filter((x) => ids.has(x.id)), r = d.refs.filter((x) => ids.has(x.id))
  if (!v.length && !s.length && !r.length) return null
  const t0 = Math.min(...v.map((x) => x.start), ...s.map((x) => x.start), ...r.map((x) => x.start))
  return { video: v.map((x) => ({ ...x, start: x.start - t0 })), script: s.map((x) => ({ ...x, start: x.start - t0 })), refs: r.map((x) => ({ ...x, start: x.start - t0 })) }
}
/** Paste (insert + ripple) at time t. Returns the new data and the pasted ids. */
export function pasteAt(d: TimelineData, cb: ClipBoard, t: number): { data: TimelineData; ids: string[] } {
  const ids: string[] = []
  let out = d
  for (const c of [...cb.video].sort((a, b) => a.start - b.start)) { const n = { ...c, id: uid(), start: t + c.start }; ids.push(n.id); out = { ...out, video: place(out.video, n, vLen) } }
  for (const s of [...cb.script].sort((a, b) => a.start - b.start)) { const n = { ...s, id: uid(), start: t + s.start }; ids.push(n.id); out = { ...out, script: place(out.script, n, sLen) } }
  for (const s of [...(cb.refs ?? [])].sort((a, b) => a.start - b.start)) { const n = { ...s, id: uid(), start: t + s.start }; ids.push(n.id); out = { ...out, refs: place(out.refs, n, (x) => x.dur) } }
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
  return { data: { ...d, video: stillsFromZero(d, video) }, playhead: side === 'start' ? c.start : t }
}

/** Every cut point on the timeline, sorted. */
export const editPoints = (d: TimelineData) =>
  [...new Set([0, ...d.video.flatMap((c) => [c.start, clipEnd(c)]), ...d.script.flatMap((s) => [s.start, s.start + s.dur]), ...d.refs.flatMap((s) => [s.start, s.start + s.dur])])].sort((a, b) => a - b)

/* ---------- Footage blocks in the script ---------- */
/** A footage block of the script; `id` is also the id of its clip on the A-roll track. */
export interface Cue { id: string; clipId: string; in: number; out: number }

/** The ids of `list` that can stay put when `list` is reordered to `want`. */
export function longestInOrder(list: string[], want: string[]): Set<string> {
  const n = list.map((id) => want.indexOf(id))
  const best = n.map(() => 1), from = n.map(() => -1)
  let end = -1
  for (let i = 0; i < n.length; i++) {
    for (let j = 0; j < i; j++) if (n[j] < n[i] && best[j] + 1 > best[i]) { best[i] = best[j] + 1; from[i] = j }
    if (end < 0 || best[i] > best[end]) end = i
  }
  const out = new Set<string>()
  for (let i = end; i >= 0; i = from[i]) out.add(list[i])
  return out
}

/** Make the A-roll track follow the script's footage blocks, listed in script order. */
export function applyCues(d: TimelineData, cues: Cue[], removed: Set<string>, reorder: boolean): TimelineData {
  let out = d.video.some((v) => removed.has(v.id)) ? removeItems(d, removed, true) : d
  const get = (id: string) => out.video.find((v) => v.id === id)

  for (const c of cues) {
    const v = get(c.id)
    if (!v || (v.clipId === c.clipId && Math.abs(v.in - c.in) < 0.006 && Math.abs(v.out - c.out) < 0.006)) continue
    const n: TLClip = { ...v, clipId: c.clipId, in: c.in, out: c.out }
    const end = clipEnd(v), delta = vLen(n) - vLen(v)
    // A clip that follows directly stays attached; otherwise only make room
    out = out.video.some((x) => x.id !== v.id && Math.abs(x.start - end) < 1e-3)
      ? { ...out, video: out.video.map((x) => (x.id === v.id ? n : x.start > end - 1e-3 ? { ...x, start: x.start + delta } : x)) }
      : { ...out, video: place(out.video, n, vLen) }
  }

  const want = cues.map((c) => c.id)
  const now = [...out.video].sort((a, b) => a.start - b.start).map((v) => v.id).filter((id) => want.includes(id))
  const stay = reorder ? longestInOrder(now, want) : new Set(now)
  const moving = new Map(out.video.filter((v) => want.includes(v.id) && !stay.has(v.id)).map((v) => [v.id, v]))
  for (const id of moving.keys()) out = removeItems(out, new Set([id]), true)
  cues.forEach((c, i) => {
    if (get(c.id)) return
    const prev = cues.slice(0, i).reverse().map((x) => get(x.id)).find(Boolean)
    const next = cues.slice(i + 1).map((x) => get(x.id)).find(Boolean)
    let start = prev ? clipEnd(prev) : next ? next.start : Math.max(0, ...out.video.map(clipEnd))
    start = out.video.find((v) => Math.abs(v.start - start) < 1e-3)?.start ?? start
    const item = moving.get(c.id) ?? { id: c.id, clipId: c.clipId, in: c.in, out: c.out, start }
    out = { ...out, video: place(out.video, { ...item, start }, vLen) }
  })
  return out
}

/** Put script passages in the order their text has in the script. Passages that aren't in the script stay where they are. */
export function orderPassages(d: TimelineData, lines: string[]): TimelineData {
  const norm = (t: string) => t.replace(/\s+/g, ' ').trim()
  const now = [...d.script].sort((a, b) => a.start - b.start)
  const free = [...now], want: string[] = []
  for (const l of lines.map(norm)) {
    const i = free.findIndex((s) => norm(s.text) === l)
    if (i >= 0) want.push(free.splice(i, 1)[0].id)
  }
  const stay = longestInOrder(now.map((s) => s.id).filter((id) => want.includes(id)), want)
  const moving = d.script.filter((s) => want.includes(s.id) && !stay.has(s.id))
  let out = d
  for (const m of moving) out = removeItems(out, new Set([m.id]), true)
  want.forEach((id, i) => {
    const item = moving.find((m) => m.id === id)
    if (!item) return
    const get = (x: string) => out.script.find((s) => s.id === x)
    const prev = want.slice(0, i).reverse().map(get).find(Boolean), next = want.slice(i + 1).map(get).find(Boolean)
    let start = prev ? prev.start + prev.dur : next ? next.start : item.start
    start = out.script.find((s) => Math.abs(s.start - start) < 1e-3)?.start ?? start
    out = { ...out, script: place(out.script, { ...item, start }, sLen) }
  })
  return out
}
