import { useEffect, useRef, useState } from 'react'
import { DND_CLIP, fmtTime, type Clip, type ClipDrag } from './types'

const N = 14
const cache = new Map<string, string[]>()

/* ---------- Frame grabbing (one video at a time so they don't fight for bandwidth) ---------- */
// Filmstrip frames for the clip you're looking at go before list posters.
const jobs: { hi: boolean; run: () => Promise<void> }[] = []
let busy = false
function queue<T>(job: () => Promise<T>, hi = true): Promise<T> {
  return new Promise<T>((res, rej) => {
    const run = () => job().then(res, rej)
    if (hi) jobs.splice(jobs.filter((j) => j.hi).length, 0, { hi, run }); else jobs.push({ hi, run })
    pump()
  })
}
async function pump() {
  if (busy) return
  const j = jobs.shift()
  if (!j) return
  busy = true
  try { await j.run() } catch { /* reported to the caller */ } finally { busy = false; pump() }
}

async function openVideo(url: string) {
  const v = document.createElement('video')
  v.muted = true; v.preload = 'metadata'; v.src = url
  await new Promise<void>((res, rej) => {
    v.onloadedmetadata = () => res(); v.onerror = () => rej(new Error('load'))
    setTimeout(() => rej(new Error('timeout')), 30000)
  })
  return v
}
async function seekTo(v: HTMLVideoElement, t: number) {
  v.currentTime = t
  await new Promise<void>((res) => { v.onseeked = () => res(); setTimeout(res, 6000) })
}
const close = (v: HTMLVideoElement) => { v.removeAttribute('src'); v.load() }

/** N evenly spaced frames between a and b (seconds). `stale()` lets a superseded zoom request bail out early. */
function frames(key: string, url: string, a: number, b: number, stale: () => boolean = () => false): Promise<string[]> {
  if (cache.has(key)) return Promise.resolve(cache.get(key)!)
  return queue(async () => {
    if (cache.has(key)) return cache.get(key)!
    if (stale()) throw new Error('stale')
    const v = await openVideo(url)
    try {
      const c = document.createElement('canvas'); c.width = 128; c.height = 72
      const g = c.getContext('2d')!
      const out: string[] = []
      for (let i = 0; i < N; i++) {
        if (stale()) throw new Error('stale')
        await seekTo(v, a + ((i + 0.5) / N) * (b - a))
        g.drawImage(v, 0, 0, c.width, c.height)
        out.push(c.toDataURL('image/jpeg', 0.6))
      }
      cache.set(key, out)
      return out
    } finally { close(v) }
  })
}

/* ---------- Poster frame for the clip list (kept in localStorage) ---------- */
const posterKey = (c: Clip) => `draftmaker:poster:${c.driveId ?? c.id}`
export const cachedPoster = (c: Clip) => { try { return localStorage.getItem(posterKey(c)) } catch { return null } }
const posterJobs = new Map<string, Promise<string | null>>()
export function posterFrame(c: Clip, url: string | null): Promise<string | null> {
  const k = posterKey(c)
  const hit = cachedPoster(c)
  if (hit) return Promise.resolve(hit)
  if (!url) return Promise.resolve(null)
  if (!posterJobs.has(k)) posterJobs.set(k, queue(async () => {
    const v = await openVideo(url)
    try {
      const d = isFinite(v.duration) ? v.duration : 0
      await seekTo(v, Math.min(d * 0.1, 30))
      if (!v.videoWidth) return null // audio only
      const cv = document.createElement('canvas'); cv.width = 128; cv.height = 72
      cv.getContext('2d')!.drawImage(v, 0, 0, cv.width, cv.height)
      const s = cv.toDataURL('image/jpeg', 0.6)
      try { localStorage.setItem(k, s) } catch { /* storage full: keep in memory only */ }
      return s
    } finally { close(v) }
  }, false).catch(() => null))
  return posterJobs.get(k)!
}

/* ---------- Zoomable filmstrip range picker ---------- */
const MIN_SPAN = 1 // seconds visible at the deepest zoom

/**
 * Hover to scrub, click-drag to pick a chunk, drag the chunk onto the timeline.
 * Zoom with + / − (or Ctrl + wheel over the strip) to pick precise in/out points; drag the edges to fine-tune.
 */
export function Filmstrip({ clipId, url, dur, range, onRange, onSeek, current, waiting }: {
  clipId: string; url: string | null; dur: number; waiting?: string; range: { in: number; out: number } | null
  onRange: (r: { in: number; out: number } | null) => void; onSeek: (t: number) => void; current: number
}) {
  const el = useRef<HTMLDivElement>(null)
  const [thumbs, setThumbs] = useState<string[]>([])
  const [detail, setDetail] = useState<{ a: number; b: number; f: string[] } | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const [building, setBuilding] = useState(false)
  const [view, setView] = useState({ a: 0, b: dur || 1 })
  const zoomed = dur > 0 && view.b - view.a < dur - 0.01
  const gen = useRef(0)

  // Reset the view for a new clip
  useEffect(() => { setView({ a: 0, b: dur || 1 }); setDetail(null) }, [clipId, dur])

  // Overview frames for the whole clip
  useEffect(() => {
    setThumbs([])
    if (!url || !dur) return
    let live = true
    setBuilding(!cache.has(clipId))
    frames(clipId, url, 0, dur).then((f) => live && setThumbs(f)).catch(() => {}).finally(() => live && setBuilding(false))
    return () => { live = false }
  }, [clipId, url, dur])

  // Sharper frames for the zoomed-in window (after the view settles)
  useEffect(() => {
    if (!url || !zoomed) { setDetail(null); return }
    const my = ++gen.current
    const t = setTimeout(() => {
      const a = Math.round(view.a * 10) / 10, b = Math.round(view.b * 10) / 10
      frames(`${clipId}:${a}:${b}`, url, a, b, () => gen.current !== my).then((f) => { if (gen.current === my) setDetail({ a, b, f }) }).catch(() => {})
    }, 350)
    return () => clearTimeout(t)
  }, [url, clipId, zoomed, view.a, view.b])

  // Keep the playhead in view while zoomed (page forward like the timeline)
  useEffect(() => {
    if (!zoomed || hover !== null) return
    const span = view.b - view.a
    if (current < view.a || current > view.b) setView(clampView(current - span * 0.1, span))
  }, [current])

  // Stop the page from zooming on Ctrl + wheel over the strip
  useEffect(() => {
    const n = el.current
    if (!n) return
    const h = (e: WheelEvent) => { if (e.ctrlKey || e.metaKey) e.preventDefault() }
    n.addEventListener('wheel', h, { passive: false })
    return () => n.removeEventListener('wheel', h)
  })

  if (!dur) return null
  const span = view.b - view.a
  function clampView(a: number, s: number) { s = Math.min(dur, Math.max(Math.min(MIN_SPAN, dur), s)); a = Math.min(dur - s, Math.max(0, a)); return { a, b: a + s } }
  const zoomAt = (factor: number, t = range ? (range.in + range.out) / 2 : current) => {
    const s = span * factor
    const rel = span ? (t - view.a) / span : 0.5
    setView(clampView(t - rel * s, s))
  }
  const fit = () => setView({ a: 0, b: dur })
  const zoomTo = (r: { in: number; out: number }) => { const pad = (r.out - r.in) * 0.25 + 0.5; setView(clampView(r.in - pad, r.out - r.in + pad * 2)) }

  const tAt = (x: number) => { const r = el.current!.getBoundingClientRect(); return Math.min(dur, Math.max(0, view.a + ((x - r.left) / r.width) * span)) }
  const pct = (t: number) => `${((t - view.a) / span) * 100}%`
  const w = (d: number) => `${(d / span) * 100}%`

  const down = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    const a = tAt(e.clientX)
    let moved = false
    const mv = (ev: PointerEvent) => {
      const b = tAt(ev.clientX)
      if (Math.abs(b - a) > span * 0.004) moved = true
      if (moved) onRange({ in: Math.min(a, b), out: Math.max(a, b) })
      onSeek(b)
    }
    const up = () => { window.removeEventListener('pointermove', mv); if (!moved) onSeek(a) }
    window.addEventListener('pointermove', mv)
    window.addEventListener('pointerup', up, { once: true })
  }
  // Drag an edge of the selection to fine-tune it
  const edge = (side: 'in' | 'out') => (e: React.PointerEvent) => {
    if (!range) return
    e.preventDefault(); e.stopPropagation()
    const mv = (ev: PointerEvent) => {
      const t = tAt(ev.clientX)
      const r = side === 'in' ? { in: Math.min(t, range.out - 0.04), out: range.out } : { in: range.in, out: Math.max(t, range.in + 0.04) }
      onRange(r); onSeek(side === 'in' ? r.in : r.out)
    }
    window.addEventListener('pointermove', mv)
    window.addEventListener('pointerup', () => window.removeEventListener('pointermove', mv), { once: true })
  }
  const wheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoomAt(e.deltaY > 0 ? 1.25 : 0.8, tAt(e.clientX)) }
    else if (zoomed && (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY))) setView(clampView(view.a + ((e.deltaX || e.deltaY) / 400) * span, span))
  }

  // Overview frames positioned by time, sharper window frames on top when zoomed
  const imgs: { s: string; t0: number; t1: number }[] = thumbs.map((s, i) => ({ s, t0: (i / N) * dur, t1: ((i + 1) / N) * dur }))
  const det = detail?.f.map((s, i) => ({ s, t0: detail.a + (i / N) * (detail.b - detail.a), t1: detail.a + ((i + 1) / N) * (detail.b - detail.a) })) ?? []
  const ticks = tickList(view.a, view.b)
  const payload: ClipDrag | null = range && range.out - range.in > 0.05 ? { clipId, in: range.in, out: range.out } : null

  return (
    <div className="strip-wrap">
      <div className="strip" ref={el} onPointerDown={down} onWheel={wheel}
        onPointerMove={(e) => { if (e.buttons) return; const t = tAt(e.clientX); setHover(t); if (url) onSeek(t) }}
        onPointerLeave={() => setHover(null)}>
        <div className="strip-frames">
          {imgs.length ? [...imgs, ...det].filter((x) => x.t1 > view.a && x.t0 < view.b).map((x, i) => (
            <img key={i + x.s.slice(-12)} src={x.s} alt="" draggable={false} style={{ left: pct(x.t0), width: w(x.t1 - x.t0) }} />
          )) : <div className={`strip-blank ${building || waiting ? 'shimmer' : ''}`} />}
        </div>
        {zoomed && <div className="strip-ticks">{ticks.map((t) => <span key={t} style={{ left: pct(t) }}>{fmtTime(t)}</span>)}</div>}
        {(building || (waiting && !thumbs.length)) && <span className="strip-msg">{building ? 'Building filmstrip…' : waiting}</span>}
        {range && range.out > view.a && range.in < view.b && (
          <div className="strip-sel" style={{ left: pct(range.in), width: w(range.out - range.in) }}
            draggable={!!payload} title="Drag this chunk onto the timeline · drag its edges to fine-tune"
            onPointerDown={(e) => e.stopPropagation()}
            onDragStart={(e) => { if (!payload) return; e.dataTransfer.setData(DND_CLIP, JSON.stringify(payload)); e.dataTransfer.effectAllowed = 'copy' }}>
            <i className="strip-edge l" onPointerDown={edge('in')} title="Drag to move the in point" />
            <span>{fmtTime(range.out - range.in)}</span>
            <i className="strip-edge r" onPointerDown={edge('out')} title="Drag to move the out point" />
          </div>
        )}
        <div className="strip-head" style={{ left: pct(current) }} />
        {hover !== null && <div className="strip-hover" style={{ left: pct(hover) }}><span>{fmtTime(hover)}</span></div>}
      </div>
      <div className="strip-zoom">
        <button className="small" title="Zoom out" disabled={!zoomed} onClick={() => zoomAt(2)}>−</button>
        <input type="range" min={0} max={100} step={1} title="Zoom (Ctrl + wheel over the strip)"
          value={Math.round(100 * Math.log(dur / span) / Math.log(Math.max(dur / Math.min(MIN_SPAN, dur), 1.0001)))}
          onChange={(e) => zoomAt(Math.pow(Math.max(dur / Math.min(MIN_SPAN, dur), 1.0001), -Number(e.target.value) / 100) * dur / span)} />
        <button className="small" title="Zoom in" onClick={() => zoomAt(0.5)}>+</button>
        <button className="small" disabled={!range} title="Zoom to the selected chunk" onClick={() => range && zoomTo(range)}>Sel</button>
        <button className="small" disabled={!zoomed} title="Show the whole clip" onClick={fit}>Fit</button>
        {zoomed && (
          <div className="strip-mini" title="Drag to move the zoomed view"
            onPointerDown={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              const go = (x: number) => setView(clampView(((x - r.left) / r.width) * dur - span / 2, span))
              go(e.clientX)
              const mv = (ev: PointerEvent) => go(ev.clientX)
              window.addEventListener('pointermove', mv)
              window.addEventListener('pointerup', () => window.removeEventListener('pointermove', mv), { once: true })
            }}>
            <i style={{ left: `${(view.a / dur) * 100}%`, width: `${(span / dur) * 100}%` }} />
          </div>
        )}
        <span className="small muted">{zoomed ? `${fmtTime(view.a)} – ${fmtTime(view.b)}` : ''}</span>
      </div>
    </div>
  )
}

/** Nice tick marks for the visible window (about 6 of them). */
function tickList(a: number, b: number) {
  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600]
  const step = steps.find((s) => (b - a) / s <= 7) ?? 3600
  const out: number[] = []
  for (let t = Math.ceil(a / step) * step; t < b; t += step) out.push(Math.round(t * 100) / 100)
  return out
}
