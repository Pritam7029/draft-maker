import { scriptBlocks } from '../lib/cues'
import { inTurns, layOut, slackOf, type Slack } from '../timeline/turns'
import { scriptDur, type TimelineData, type TLScript } from '../timeline/types'

export const cleanText = (t: string) => t.replace(/\s+/g, ' ').trim()

/** A line to read aloud, and the footage block it comes after in the script (null = before any footage). */
export interface Line { text: string; after: string | null }

/**
 * The script's narration lines: no headings, notes to the editor or footage blocks, and not what people
 * say in a clip when that is written out under it.
 */
export function narrationLines(html: string): Line[] {
  const out: Line[] = []
  let after: string | null = null, clip = false // clip = still in the text that belongs to the footage above
  for (const b of scriptBlocks(html)) {
    if (b.type === 'footage') { after = b.cueId; clip = true; continue }
    if (b.note || (clip && b.quote)) continue
    clip = false
    if (!b.heading) out.push({ text: cleanText(b.text), after })
  }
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

/** Put clips and the lines on the Script track in the order of the script, taking turns. */
export function arrange(d: TimelineData, lines: Line[], slack?: Slack): TimelineData {
  const used = new Set<number>(), onTl = new Set(d.video.map((v) => v.id))
  const at: (string | null)[] = []
  for (const l of lines) at.push(l.after && onTl.has(l.after) ? l.after : l.after ? at[at.length - 1] ?? null : null)
  let last = { n: -1, after: null as string | null }
  const placed = groups(d).map((g) => {
    const i = lines.findIndex((l, k) => !used.has(k) && l.text === g.text)
    if (i >= 0) { used.add(i); last = { n: i, after: at[i] } } else last = { ...last, n: last.n + 0.001 } // not in the script: stays with the line before it
    return { ...last, ids: g.items.map((s) => s.id) }
  }).sort((a, b) => a.n - b.n)
  const under = (id: string | null) => placed.filter((p) => p.after === id).flatMap((p) => p.ids)
  const clips = [...d.video].sort((a, b) => a.start - b.start)
  return layOut(d, [...under(null), ...clips.flatMap((v) => [v.id, ...under(v.id)])], slack)
}

/**
 * Make the Script track say what the script says, taking turns with the clips. Pauses that were left on
 * purpose stay; `fresh` lays everything out again without them.
 */
export function layLines(d: TimelineData, lines: Line[], durOf: (text: string) => number | undefined, fresh = false): TimelineData {
  const taking = inTurns(d)
  if (!fresh && trackMatches(d, lines) && (taking || !d.video.length)) return d
  const old = groups(d)
  const script = lines.flatMap((l): TLScript[] => {
    const i = old.findIndex((g) => g.text === l.text)
    return i >= 0 ? old.splice(i, 1)[0].items : [{ id: crypto.randomUUID(), text: l.text, start: 0, dur: durOf(l.text) ?? scriptDur(l.text) }]
  })
  // Line starts are only used to keep the order until everything is laid out
  let t = 0
  const queued = script.map((s) => { const n = { ...s, start: t }; t += s.dur; return n })
  return arrange({ ...d, script: queued }, lines, !fresh && taking ? slackOf(d) : undefined)
}
