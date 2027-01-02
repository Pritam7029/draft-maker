import { scriptBlocks } from '../lib/cues'
import { longestInOrder } from '../timeline/ops'
import { scriptDur, type TimelineData, type TLScript } from '../timeline/types'

export const cleanText = (t: string) => t.replace(/\s+/g, ' ').trim()

/** A line to read aloud, and the footage block it belongs with (null = just follows the line before). */
export interface Line { text: string; cueId: string | null }

/**
 * The script's narration lines, without headings, notes to the editor and footage blocks. A run of lines goes with the
 * footage written under it; if the script opens with footage, with the footage written above it.
 */
export function narrationLines(html: string): Line[] {
  const blocks = scriptBlocks(html).filter((b) => b.type === 'footage' || (!b.heading && !b.note))
  const above = blocks[0]?.type === 'footage'
  const out: Line[] = []
  let first = true, cue: string | null = null
  blocks.forEach((b, i) => {
    if (b.type === 'footage') { cue = b.cueId; first = true; return }
    const next = blocks.slice(i).find((x) => x.type === 'footage')
    out.push({ text: cleanText(b.text), cueId: !first ? null : above ? cue : next?.type === 'footage' ? next.cueId : null })
    first = false
  })
  return out
}

/** Pieces of one line that was cut on the timeline count as one. */
function groups(d: TimelineData) {
  const out: { text: string; items: TLScript[] }[] = []
  for (const s of [...d.script].sort((a, b) => a.start - b.start)) {
    const text = cleanText(s.text), last = out[out.length - 1]
    if (s.off && last?.text === text) last.items.push(s)
    else out.push({ text, items: [s] })
  }
  return out
}
export const trackMatches = (d: TimelineData, lines: Line[]) => {
  const g = groups(d)
  return g.length === lines.length && g.every((x, i) => x.text === lines[i].text)
}
/** Blocks on the Script track that are not lines of the script. */
export const strays = (d: TimelineData, lines: Line[]) => {
  const have = new Set(lines.map((l) => l.text))
  return groups(d).filter((g) => !have.has(g.text)).length
}

/**
 * Make the Script track say what the script says, in the same order. Lines already on the track stay
 * where they are; a new or edited line takes the place of the one it replaced, or starts with its footage.
 * `fresh` lines every line up with its footage again, wherever it was before.
 */
export function layLines(d: TimelineData, lines: Line[], durOf: (text: string) => number | undefined, fresh = false): TimelineData {
  if (!fresh && trackMatches(d, lines)) return d
  const old = groups(d), used = new Set<number>()
  const match = lines.map((l) => { const i = old.findIndex((g, k) => !used.has(k) && g.text === l.text); if (i >= 0) used.add(i); return i })
  const key = (i: number) => String(i)
  const kept = match.filter((i) => i >= 0)
  const stay = fresh ? new Set<string>() : longestInOrder([...kept].sort((a, b) => a - b).map(key), kept.map(key))
  const replaced = fresh ? [] : old.filter((_, i) => !used.has(i))
  const startOf = new Map(d.video.map((v) => [v.id, v.start]))
  const script: TLScript[] = []
  let end = 0
  lines.forEach((l, n) => {
    const g = match[n] >= 0 ? old[match[n]] : null
    let start = l.cueId ? startOf.get(l.cueId) ?? 0 : 0
    if (g && stay.has(key(match[n]))) start = g.items[0].start
    else {
      const later = match.slice(n + 1).find((i) => i >= 0 && stay.has(key(i)))
      const limit = later === undefined ? Infinity : old[later].items[0].start
      const i = replaced.findIndex((r) => r.items[0].start >= end - 0.01 && r.items[0].start < limit)
      if (i >= 0) start = replaced.splice(i, 1)[0].items[0].start
    }
    start = Math.max(start, end)
    const items = g ? g.items : [{ id: crypto.randomUUID(), text: l.text, start, dur: durOf(l.text) ?? scriptDur(l.text) }]
    const shift = start - items[0].start
    for (const s of items) {
      const at = Math.max(s.start + shift, end)
      script.push({ ...s, start: at })
      end = at + s.dur
    }
  })
  return { ...d, script }
}
