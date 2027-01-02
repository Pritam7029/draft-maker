import { isStill, type TimelineData } from './types'

/**
 * Clips and narration take turns: a narration line never plays under a video clip. Still images have no
 * sound, so they stay on screen while the narration goes on.
 */
type Kind = 'still' | 'line' | 'clip'
interface El { id: string; kind: Kind; start: number; len: number }
const EPS = 0.02
const RANK: Record<Kind, number> = { still: 0, line: 1, clip: 2 }

/** Everything on the A-roll and Script tracks, in playing order. */
function elements(d: TimelineData): El[] {
  const stills = new Set(d.clips.filter(isStill).map((c) => c.id))
  return [
    ...d.video.map((v): El => ({ id: v.id, kind: stills.has(v.clipId) ? 'still' : 'clip', start: v.start, len: v.out - v.in })),
    ...d.script.map((s): El => ({ id: s.id, kind: 'line', start: s.start, len: s.dur })),
  ].sort((a, b) => (Math.abs(a.start - b.start) < EPS ? RANK[a.kind] - RANK[b.kind] : a.start - b.start))
}
export const playOrder = (d: TimelineData) => elements(d).map((e) => e.id)

/** True when there are both clips and lines, and none of them overlap. */
export function inTurns(d: TimelineData): boolean {
  const all = elements(d), clips = all.filter((e) => e.kind === 'clip'), lines = all.filter((e) => e.kind === 'line')
  return !!clips.length && !!lines.length && !lines.some((l) => clips.some((c) => l.start < c.start + c.len - EPS && c.start < l.start + l.len - EPS))
}

/** Where each kind of item can start, given what came before it. */
class Cursor {
  aroll = 0; line = 0; clip = 0
  ready(k: Kind) { return k === 'line' ? Math.max(this.line, this.clip) : Math.max(this.aroll, this.line) }
  add(e: El, start: number) {
    const end = start + e.len
    if (e.kind === 'line') this.line = Math.max(this.line, end)
    else { this.aroll = Math.max(this.aroll, end); if (e.kind === 'clip') this.clip = Math.max(this.clip, end) }
  }
}

/** Pauses someone left on purpose, and images that come in partway through a line. */
export type Slack = Map<string, { gap: number } | { line: string; offset: number }>
export function slackOf(d: TimelineData): Slack {
  const out: Slack = new Map(), at = new Cursor()
  let line: El | null = null
  for (const e of elements(d)) {
    if (e.kind === 'still' && line && e.start < line.start + line.len - EPS) out.set(e.id, { line: line.id, offset: e.start - line.start })
    else if (e.start - at.ready(e.kind) > EPS) out.set(e.id, { gap: e.start - at.ready(e.kind) })
    at.add(e, e.start)
    if (e.kind === 'line') line = e
  }
  return out
}

/** Play the items one after another in this order. */
export function layOut(d: TimelineData, order: string[], slack: Slack = new Map()): TimelineData {
  const els = new Map(elements(d).map((e) => [e.id, e])), at = new Cursor(), start = new Map<string, number>()
  for (const id of order) {
    const e = els.get(id), s = slack.get(id)
    if (!e || start.has(id)) continue
    let t = at.ready(e.kind)
    if (s && 'gap' in s) t += s.gap
    else if (s && start.has(s.line)) t = Math.max(at.aroll, start.get(s.line)! + s.offset)
    start.set(id, t)
    at.add(e, t)
  }
  const move = <T extends { id: string; start: number }>(list: T[]) =>
    list.map((x) => { const t = start.get(x.id) ?? x.start; return Math.abs(t - x.start) < 1e-6 ? x : { ...x, start: t } }).sort((a, b) => a.start - b.start)
  return { ...d, video: move(d.video), script: move(d.script) }
}

/**
 * After an edit to a timeline that takes turns, make it take turns again without changing the order of
 * what wasn't touched. `moved` items go where they were dropped. `close` also closes the hole an edit left.
 */
export function keepTurns(prev: TimelineData, next: TimelineData, moved: Iterable<string> = [], close = false): TimelineData {
  if (next === prev || next.vLocked || next.sLocked || !inTurns(prev)) return next // a locked track stays put
  const mv = new Set(moved), now = elements(next), alive = new Set(now.map((e) => e.id))
  const before = elements(prev), was = new Map(before.map((e) => [e.id, e]))
  const list = before.filter((e) => alive.has(e.id) && !mv.has(e.id))
  const kept = new Set(list.map((e) => e.id))
  const clean = !next.script.length || !next.video.length || inTurns(next)
  if (!close && clean && now.filter((e) => kept.has(e.id)).map((e) => e.id).join() === list.map((e) => e.id).join()) return next
  for (const e of now) {
    if (kept.has(e.id)) continue
    const i = list.findIndex((x) => { const s = (was.get(x.id) ?? x).start; return s > e.start + EPS || (s > e.start - EPS && RANK[x.kind] > RANK[e.kind]) })
    list.splice(i < 0 ? list.length : i, 0, e)
  }
  const slack = slackOf(prev)
  for (const id of mv) slack.delete(id)
  return layOut(next, list.map((e) => e.id), slack)
}
