import { useEffect, useRef, useState } from 'react'
import { DND_CLIP, fmtTime, type ClipDrag } from './types'

const N = 14
const cache = new Map<string, string[]>()

/** Grab N evenly spaced frames from a video (same-origin URLs only; cross-origin leaves the strip blank). */
let chain: Promise<unknown> = Promise.resolve()
/** Filmstrips are built one at a time so they don't compete for bandwidth. */
function frames(key: string, url: string, dur: number): Promise<string[]> {
  if (cache.has(key)) return Promise.resolve(cache.get(key)!)
  const job = chain.then(() => buildFrames(key, url, dur))
  chain = job.catch(() => {})
  return job
}

async function buildFrames(key: string, url: string, dur: number): Promise<string[]> {
  if (cache.has(key)) return cache.get(key)!
  const v = document.createElement('video')
  v.muted = true; v.preload = 'auto'; v.src = url
  await new Promise<void>((res, rej) => { v.onloadeddata = () => res(); v.onerror = () => rej() })
  const c = document.createElement('canvas'); c.width = 128; c.height = 72
  const g = c.getContext('2d')!
  const out: string[] = []
  for (let i = 0; i < N; i++) {
    v.currentTime = ((i + 0.5) / N) * dur
    await new Promise<void>((res) => { v.onseeked = () => res(); setTimeout(res, 2500) })
    g.drawImage(v, 0, 0, c.width, c.height)
    out.push(c.toDataURL('image/jpeg', 0.6))
  }
  v.removeAttribute('src'); v.load()
  cache.set(key, out)
  return out
}

/**
 * Filmstrip range picker: hover to scrub the source video, click-drag across the strip to pick a chunk,
 * then drag the highlighted chunk straight onto the timeline.
 */
export function Filmstrip({ clipId, url, dur, range, onRange, onSeek, current, waiting }: {
  clipId: string; url: string | null; dur: number; waiting?: string; range: { in: number; out: number } | null
  onRange: (r: { in: number; out: number } | null) => void; onSeek: (t: number) => void; current: number
}) {
  const el = useRef<HTMLDivElement>(null)
  const [thumbs, setThumbs] = useState<string[]>([])
  const [hover, setHover] = useState<number | null>(null)
  const [building, setBuilding] = useState(false)

  useEffect(() => {
    setThumbs([])
    if (!url || !dur) return
    let live = true
    setBuilding(!cache.has(clipId))
    frames(clipId, url, dur).then((f) => live && setThumbs(f)).catch(() => {}).finally(() => live && setBuilding(false))
    return () => { live = false }
  }, [clipId, url, dur])

  if (!dur) return null
  const tAt = (x: number) => { const r = el.current!.getBoundingClientRect(); return Math.min(dur, Math.max(0, ((x - r.left) / r.width) * dur)) }
  const pct = (t: number) => `${(t / dur) * 100}%`

  const down = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    const a = tAt(e.clientX)
    let moved = false
    const mv = (ev: PointerEvent) => {
      const b = tAt(ev.clientX)
      if (Math.abs(b - a) > dur * 0.004) moved = true
      if (moved) onRange({ in: Math.min(a, b), out: Math.max(a, b) })
      onSeek(b)
    }
    const up = () => {
      window.removeEventListener('pointermove', mv)
      if (!moved) onSeek(a)
    }
    window.addEventListener('pointermove', mv)
    window.addEventListener('pointerup', up, { once: true })
  }

  const payload: ClipDrag | null = range && range.out - range.in > 0.05 ? { clipId, in: range.in, out: range.out } : null
  return (
    <div className="strip" ref={el} onPointerDown={down}
      onPointerMove={(e) => { if (e.buttons) return; const t = tAt(e.clientX); setHover(t); if (url) onSeek(t) }}
      onPointerLeave={() => setHover(null)}>
      <div className="strip-frames">
        {thumbs.length ? thumbs.map((s, i) => <img key={i} src={s} alt="" draggable={false} />) : <div className={`strip-blank ${building || waiting ? 'shimmer' : ''}`} />}
      </div>
      {(building || (waiting && !thumbs.length)) && <span className="strip-msg">{building ? 'Building filmstrip…' : waiting}</span>}
      {range && (
        <div className="strip-sel" style={{ left: pct(range.in), width: pct(range.out - range.in) }}
          draggable={!!payload} title="Drag this chunk onto the timeline"
          onPointerDown={(e) => e.stopPropagation()}
          onDragStart={(e) => { if (!payload) return; e.dataTransfer.setData(DND_CLIP, JSON.stringify(payload)); e.dataTransfer.effectAllowed = 'copy' }}>
          <span>{fmtTime(range.out - range.in)}</span>
        </div>
      )}
      <div className="strip-head" style={{ left: pct(current) }} />
      {hover !== null && <div className="strip-hover" style={{ left: pct(hover) }}><span>{fmtTime(hover)}</span></div>}
    </div>
  )
}
