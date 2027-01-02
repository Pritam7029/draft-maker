import type { Node as PMNode } from '@tiptap/pm/model'
import { parseDriveLink } from '../timeline/drive'
import { parseRange, type TimeRange } from './cues'

/**
 * Finds the links in a script and the clip times written next to them, e.g.
 * "(Clip @ 23.31 — 23.40)" linked to a Drive video, or "Show this image of the car".
 */
export type LinkKind =
  | 'drive'  // a file on Google Drive (video or image)
  | 'video'  // a direct link to a video file
  | 'image'  // a picture, or a page that shows one
  | 'folder' | 'youtube' | 'page' // can't be placed on the timeline

/** One thing to place: a link with one stretch of time. A link with two times gives two of these. */
export interface ScriptItem {
  key: string
  pos: number // start of the top-level block that holds the link
  replace: boolean // the block says nothing else, so footage blocks can take its place
  href: string
  kind: LinkKind
  driveId?: string
  resourceKey?: string
  range: TimeRange | null
  time: string // the time as written, when it can't be used as it is
  text: string // the block's text
  together: boolean // the script asks for several things on screen at once
  /** Footage already placed right under this block. */
  below: { clipId: string | null; name: string; range: TimeRange | null }[]
}

/* ---------- Times ---------- */
const T = String.raw`\d{1,3}(?:[:.]\d{1,2}){1,2}(?:\.\d+)?`
const RANGE = new RegExp(String.raw`(?<![\d.:])(${T})\s*(?:[-–—→]+|to|until)\s*(${T})(?!\d|:\d)`, 'gi')
const ONE = new RegExp(String.raw`(?<![\d.:])(${T})(?!\d|:\d)`)

/** Scripts write minutes.seconds ("23.31") as well as "23:31". With a colon, a dot means a fraction ("1:02.5"). */
export function parseClock(s: string): number | null {
  const x = s.trim()
  const parts = x.includes(':') ? x.split(':') : x.split('.')
  if (parts.length < 2 || parts.length > 3) return null
  if (!/^\d+$/.test(parts[0]) || parts.slice(1).some((p) => !/^\d{2}(\.\d+)?$/.test(p) || Number(p) >= 60)) return null
  return parts.reduce((a, p) => a * 60 + Number(p), 0)
}
/** "23.31 — 23.40", "3:20-3:27" or "30s to 43s". */
export function parseClipTime(text: string): TimeRange | null {
  const m = [...text.trim().matchAll(RANGE)]
  if (m.length === 1 && m[0][0].length === text.trim().length) {
    const a = parseClock(m[0][1]), b = parseClock(m[0][2])
    return a != null && b != null && b - a > 0.05 ? { in: a, out: b } : null
  }
  return m.length ? null : parseRange(text)
}
const timesIn = (text: string) => [...text.matchAll(RANGE)].map((m) => m[0].trim())

/* ---------- Links ---------- */
/** Google Docs wraps links as google.com/url?q=… */
function unwrap(href: string): string {
  try {
    const u = new URL(href)
    if (/(^|\.)google\.[a-z.]+$/.test(u.hostname) && u.pathname === '/url') return u.searchParams.get('q') ?? u.searchParams.get('url') ?? href
  } catch { /* not a full address */ }
  return href
}
const PICTURE = /\b(images?|photos?|photographs?|pictures?|pics?|mug\s?shots?|screenshots?|portraits?|headlines?)\b/i

export function classify(href: string, text: string): Pick<ScriptItem, 'href' | 'kind' | 'driveId' | 'resourceKey'> | null {
  const link = unwrap(href)
  let u: URL
  try { u = new URL(link) } catch { return null }
  if (!/^https?:$/.test(u.protocol)) return null
  const host = u.hostname.replace(/^www\./, '')
  if (host === 'drive.google.com') {
    const d = parseDriveLink(link)
    if (!d) return { href: link, kind: 'page' }
    return { href: link, kind: d.kind === 'folder' ? 'folder' : 'drive', driveId: d.id, resourceKey: d.resourceKey }
  }
  if (/^((m|music)\.)?youtube\.com$|^youtu\.be$/.test(host)) return { href: link, kind: 'youtube' }
  if (/\.(mp4|m4v|webm|mov)$/i.test(u.pathname)) return { href: link, kind: 'video' }
  if (/\.(jpe?g|png|webp|gif|avif)$/i.test(u.pathname) || host === 'share.google' || host === 'images.app.goo.gl'
    || (/^google\./.test(host) && u.pathname === '/imgres') || PICTURE.test(text)) return { href: link, kind: 'image' }
  return { href: link, kind: 'page' }
}

/* ---------- One line of the script ---------- */
export interface Run { text: string; href?: string }
const BARE = /https?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?]/g
const FILLER = /\b(play|show|clips?|videos?|footage|this|the|images?|photos?|pictures?|here|link|at|from|and)\b|[^\p{L}\p{N}]/giu

/** The links in one line with their times, and whether the line says anything besides them. */
export function readLine(input: Run[]): { links: { href: string; times: string[]; start?: string }[]; bare: boolean } {
  const runs: (Run & { plain?: boolean })[] = []
  for (const r of input) {
    const parts: Run[] = []
    if (r.href) parts.push(r)
    else {
      let at = 0
      for (const m of r.text.matchAll(BARE)) { parts.push({ text: r.text.slice(at, m.index) }, { text: '', href: m[0] }); at = m.index + m[0].length }
      parts.push({ text: r.text.slice(at) })
    }
    for (const p of parts) {
      const last = runs[runs.length - 1]
      if (last && last.href === p.href) last.text += p.text
      // A link around nothing but a space is a leftover from the word processor
      else if (r.href && !p.text.trim()) { if (last && !last.href) last.text += ' '; else runs.push({ text: ' ' }) }
      // The address itself, written as its own link text
      else runs.push(p.href && /^https?:\/\//.test(p.text.trim()) ? { ...p, text: '' } : { ...p })
    }
  }
  const links: { href: string; own: string; after: string; before: string }[] = []
  let before = ''
  for (const r of runs) {
    if (r.href) { links.push({ href: r.href, own: r.text, after: '', before }); before = '' }
    else { if (links.length) links[links.length - 1].after += r.text; before = r.text }
  }
  // "1.20 – 1.30: <link>": times written in front of each link
  const front = !!links.length && !links.some((l) => timesIn(l.own).length) && timesIn(links[0].before).length > 0
  const all = runs.map((r) => r.text).join(' ')
  return {
    links: links.map((l) => {
      const text = front ? l.before : `${l.own} ${l.after}`
      const times = timesIn(text)
      return { href: l.href, times, start: times.length ? undefined : text.match(ONE)?.[1] }
    }),
    bare: !all.replace(RANGE, ' ').replace(FILLER, ''),
  }
}

/* ---------- The whole script ---------- */
const TOGETHER = /\b(simultaneous(ly)?|side[\s-]by[\s-]side|split[\s-]?screen|at the same time)\b/i

export function scanLinks(doc: PMNode): ScriptItem[] {
  const out: ScriptItem[] = []
  let together = false // "[Play these two clips simultaneously" is often a line of its own
  doc.forEach((top, pos, index) => {
    if (top.type.name === 'footage') return
    const below: ScriptItem['below'] = []
    for (let i = index + 1; i < doc.childCount && doc.child(i).type.name === 'footage'; i++) {
      const f = doc.child(i)
      below.push({ clipId: f.attrs.clipId, name: f.attrs.name, range: parseRange(f.textContent) })
    }
    const lines: PMNode[] = []
    if (top.isTextblock) lines.push(top)
    else top.descendants((n) => { if (n.isTextblock) lines.push(n); return !n.isTextblock })
    let found = false
    lines.forEach((line, l) => {
      const runs: Run[] = []
      line.forEach((n) => runs.push({ text: n.isText ? n.text! : ' ', href: n.marks.find((m) => m.type.name === 'link')?.attrs.href }))
      const r = readLine(runs), text = line.textContent.replace(/\s+/g, ' ').trim()
      r.links.forEach((link, i) => {
        const c = classify(link.href, text)
        if (!c) return
        found = true
        const base = { ...c, pos, replace: r.bare && line === top && top.type.name === 'paragraph', text, below, together: together || TOGETHER.test(text) }
        const still = c.kind === 'image'
        const times = !still && link.times.length ? link.times : ['']
        times.forEach((t, k) => out.push({
          ...base, key: `${index}.${l}.${i}.${k}`, range: t ? parseClipTime(t) : null,
          time: t || (!still && link.start ? `${link.start} – ` : ''),
        }))
      })
    })
    together = found ? together : TOGETHER.test(top.textContent)
  })
  return out
}
