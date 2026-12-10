import { clipEnd, scriptDur, type TimelineData, type TLClip, type TLScript } from './types'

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

/** Remove gaps on both tracks. */
export function closeGaps(d: TimelineData): TimelineData {
  let t = 0
  const video = [...d.video].sort((a, b) => a.start - b.start).map((c) => { const n = { ...c, start: t }; t += vLen(c); return n })
  t = 0
  const script = [...d.script].sort((a, b) => a.start - b.start).map((s) => { const n = { ...s, start: t }; t += s.dur; return n })
  return { ...d, video, script }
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
]
