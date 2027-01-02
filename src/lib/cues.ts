/**
 * Script block format (scripts.html). Every top-level element is one block:
 *  - narration: p, h1-h3, ul, ol, blockquote
 *  - footage:   <p data-footage="CUE_ID" data-clip="CLIP_ID" data-name="FILE">🎬 FILE <span data-time>0:30 – 0:43</span></p>
 * CUE_ID is the id of the matching clip on the timeline (TimelineData.video[].id).
 * The visible text is the truth: tools that drop attributes (the Claude connector) can write
 * "🎬 FILE 0:30 – 0:43" as a plain paragraph and it is read as a footage block.
 */
export const CUE_ICON = '🎬'
export interface TimeRange { in: number; out: number }

const T = String.raw`(?:(?:\d+:)?\d{1,3}:\d{2}(?:\.\d+)?|\d+(?:\.\d+)?\s*s(?:ec(?:ond)?s?)?)`
const DASH = String.raw`\s*(?:-|–|—|→|to)\s*`
const CANONICAL = new RegExp(String.raw`^${CUE_ICON}\s*(?:(.*?)\s+)?(${T}${DASH}${T})\s*$`, 'iu')
const TYPED = new RegExp(String.raw`^(?:${CUE_ICON}\s*)?\[?\s*(?:(.*?)[\s,|@:\[(]+)??(?:from\s+)?(${T}${DASH}${T})\s*[\])]*\s*$`, 'iu')

/** "0:30", "1:02:03.5", "30s" or "30" to seconds. */
export function parseTime(s: string): number | null {
  const x = s.trim().replace(/\s*s(ec(ond)?s?)?$/i, '')
  if (!/^(\d+:){0,2}\d+(\.\d+)?$/.test(x)) return null
  return x.split(':').reduce((a, p) => a * 60 + Number(p), 0)
}
export function parseRange(text: string): TimeRange | null {
  const m = text.trim().match(new RegExp(`^(.+?)${DASH}(.+)$`, 'i'))
  const a = m && parseTime(m[1]), b = m && parseTime(m[2])
  return a != null && b != null && b - a > 0.05 ? { in: a, out: b } : null
}
/** 30 → "0:30", 30.5 → "0:30.5" (hundredths at most). */
export function cueTime(s: number): string {
  const c = Math.max(0, Math.round(s * 100)), m = Math.floor(c / 6000)
  const [sec, dec] = ((c - m * 6000) / 100).toFixed(2).split('.')
  const d = dec.replace(/0+$/, '')
  return `${m}:${sec.padStart(2, '0')}${d ? '.' + d : ''}`
}
export const cueText = (r: TimeRange) => `${cueTime(r.in)} – ${cueTime(r.out)}`
export const sameTime = (a: number, b: number) => Math.abs(a - b) < 0.006

/** Split "🎬 name 0:30 – 0:43" into its parts. */
export function matchCue(text: string): { name: string; time: string } | null {
  const m = text.trim().match(CANONICAL)
  return m ? { name: (m[1] ?? '').trim(), time: m[2].trim() } : null
}
/** The looser forms people type by hand: "clip.mp4 0:30-0:43", "[0:30 to 0:43]", "clip 30s to 43s". */
export function matchTyped(text: string): { name: string; time: string } | null {
  const m = text.trim().match(TYPED)
  return m ? { name: (m[1] ?? '').trim(), time: m[2].trim() } : null
}

const base = (n: string) => n.trim().toLowerCase().replace(/\.[a-z0-9]{2,4}$/, '')
/** Find a clip by file name; the extension and letter case don't matter. */
export function clipByName<C extends { name: string }>(clips: C[], name: string): C | undefined {
  const n = name.trim().toLowerCase()
  if (!n) return undefined
  return clips.find((c) => c.name.toLowerCase() === n) ?? clips.find((c) => base(c.name) === base(n))
}

export type ScriptBlock =
  | { type: 'narration'; text: string; heading?: boolean; note?: boolean; quote?: boolean } // note = an instruction to the editor; quote = what someone says, e.g. Detective: “…”
  | { type: 'footage'; cueId: string | null; clipId: string | null; name: string; range: TimeRange | null }

/** The script as an ordered list of blocks, e.g. to read narration aloud and skip footage. */
export function scriptBlocks(html: string): ScriptBlock[] {
  const body = new DOMParser().parseFromString(html, 'text/html').body
  return [...body.children].map((el): ScriptBlock => {
    const text = el.textContent ?? '', m = matchCue(text)
    if (el.tagName === 'P' && (el.hasAttribute('data-footage') || m))
      return {
        type: 'footage', cueId: el.getAttribute('data-footage') || null, clipId: el.getAttribute('data-clip'),
        name: m?.name || el.getAttribute('data-name') || '', range: m && parseRange(m.time),
      }
    el.querySelectorAll('br').forEach((b) => b.replaceWith('\n'))
    el.querySelectorAll('li').forEach((li) => li.append('\n'))
    const line = (el.textContent ?? '').trim(), next = el.nextElementSibling
    // "Note: …", "[Play these two clips …]", and lines whose link became the footage block below them
    const note = /^\W*note\s*:/i.test(line) || line.startsWith('[') || !/[\p{L}\p{N}]/u.test(line)
      || (!!el.querySelector('a[href^="http"]') && !!next && (next.hasAttribute('data-footage') || !!matchCue(next.textContent ?? '')))
    const italic = [...el.querySelectorAll('em, i')].filter((x) => !x.parentElement!.closest('em, i')).map((x) => x.textContent).join('').trim() === line
    const quote = /^(?!narrator|narration|voice|host|vo\b)[^:“”".!?]{1,60}:\s*\S/i.test(line) && (italic || /^[^:]*:\s*[“"‘']/.test(line))
    return { type: 'narration', text: line, ...(quote ? { quote } : {}), ...(/^H\d$/.test(el.tagName) ? { heading: true } : {}), ...(note ? { note } : {}) }
  }).filter((b) => b.type === 'footage' || b.text)
}
