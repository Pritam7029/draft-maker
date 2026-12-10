import { useEffect, useRef, useState } from 'react'
import { useApp } from '../state/AppContext'
import { tl, useTimeline } from '../timeline/store'
import { closeGaps, edgesOf, insertClip, insertScript, moveScript, moveVideo, snap } from '../timeline/ops'
import { download, toFcpXml, toSrt } from '../timeline/export'
import { isPlayerMounted } from './PlayerPanel'
import { DND_REF, ensureRefClip, type Ref } from '../refs/store'
import { DND_CLIP, clipEnd, fmtTime, totalDuration, type ClipDrag, type TimelineData, type TLClip, type TLScript } from '../timeline/types'

type Drag = { kind: 'v' | 's'; mode: 'move' | 'l' | 'r'; id: string; x0: number; orig: TLClip | TLScript }
const HEAD = 64 // px of track header

export function TimelinePanel() {
  const { current, scriptApi } = useApp()
  const st = useTimeline(current?.id)
  const { data, playhead, playing } = st
  const [pps, setPps] = useState(20) // pixels per second
  const [sel, setSel] = useState<string | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const [showExport, setShowExport] = useState(false)
  const [dropHint, setDropHint] = useState<'v' | 's' | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const byId = new Map(data.clips.map((c) => [c.id, c]))
  const total = totalDuration(data)
  const width = Math.max(total + 30, (scroller.current?.clientWidth ?? 800) / pps) * pps

  // Wall-clock playback when the Player panel is closed
  useEffect(() => {
    if (!playing || isPlayerMounted()) return
    let last = performance.now(), raf = 0
    const tick = (now: number) => {
      const t = tl.get().playhead + (now - last) / 1000; last = now
      if (t >= totalDuration(tl.get().data)) { tl.setPlaying(false); return }
      tl.setPlayhead(t); raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing])

  // Keep the playhead in view while playing
  useEffect(() => {
    const el = scroller.current
    if (!el || !playing) return
    const x = HEAD + playhead * pps
    if (x > el.scrollLeft + el.clientWidth - 40) el.scrollLeft = x - HEAD - 40
  }, [playhead, playing, pps])

  // Pointer drag: move / trim
  useEffect(() => {
    if (!drag) return
    const tol = 8 / pps
    const move = (e: PointerEvent) => {
      const dt = (e.clientX - drag.x0) / pps
      const edges = edgesOf(tl.get().data, drag.id, tl.get().playhead)
      tl.update((d) => {
        if (drag.kind === 'v') {
          const o = drag.orig as TLClip
          const src = byId.get(o.clipId)?.duration ?? Infinity
          let n: TLClip
          if (drag.mode === 'move') {
            let s = snap(o.start + dt, edges, tol)
            if (s === o.start + dt) s = snap(o.start + dt + o.out - o.in, edges, tol) - (o.out - o.in)
            n = { ...o, start: Math.max(0, s) }
          } else if (drag.mode === 'l') {
            const s = snap(o.start + dt, edges, tol)
            const inS = Math.min(Math.max(0, o.in - o.start, o.in + (s - o.start)), o.out - 0.2)
            n = { ...o, in: inS, start: o.start + (inS - o.in) }
          } else {
            const end = snap(clipEnd(o) + dt, edges, tol)
            n = { ...o, out: Math.min(src, Math.max(o.in + 0.2, o.out + (end - clipEnd(o)))) }
          }
          return { ...d, video: d.video.map((x) => (x.id === o.id ? n : x)) }
        }
        const o = drag.orig as TLScript
        let n: TLScript
        if (drag.mode === 'move') n = { ...o, start: Math.max(0, snap(o.start + dt, edges, tol)) }
        else if (drag.mode === 'l') { const s = Math.min(Math.max(0, snap(o.start + dt, edges, tol)), o.start + o.dur - 0.3); n = { ...o, start: s, dur: o.dur + (o.start - s) } }
        else n = { ...o, dur: Math.max(0.3, snap(o.start + o.dur + dt, edges, tol) - o.start) }
        return { ...d, script: d.script.map((x) => (x.id === o.id ? n : x)) }
      })
    }
    const up = () => {
      tl.update((d) => {
        if (drag.kind === 'v') { const c = d.video.find((x) => x.id === drag.id); return c ? moveVideo(d, c) : d }
        const s = d.script.find((x) => x.id === drag.id); return s ? moveScript(d, s) : d
      })
      setDrag(null)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up, { once: true })
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
  }, [drag, pps])

  if (!current) return <div className="panel-body pad"><p className="muted">Open or upload a script first.</p></div>

  const timeAt = (e: { clientX: number }, el: HTMLElement) => Math.max(0, (e.clientX - el.getBoundingClientRect().left) / pps)
  const startDrag = (e: React.PointerEvent, kind: Drag['kind'], mode: Drag['mode'], item: TLClip | TLScript) => {
    e.stopPropagation(); e.preventDefault()
    setSel(item.id)
    setDrag({ kind, mode, id: item.id, x0: e.clientX, orig: item })
  }
  const remove = () => {
    if (!sel) return
    tl.update((d) => ({ ...d, video: d.video.filter((x) => x.id !== sel), script: d.script.filter((x) => x.id !== sel) }))
    setSel(null)
  }
  const scrubFrom = (e: React.PointerEvent, el: HTMLElement) => {
    tl.setPlayhead(timeAt(e, el))
    const mv = (ev: PointerEvent) => tl.setPlayhead(timeAt(ev, el))
    window.addEventListener('pointermove', mv)
    window.addEventListener('pointerup', () => window.removeEventListener('pointermove', mv), { once: true })
  }
  const addSelection = () => {
    const t = window.getSelection()?.toString().trim()
    if (t) tl.update((d) => insertScript(d, t))
  }
  const addAllParagraphs = () => {
    const text = scriptApi.current?.getText() ?? ''
    const paras = text.split(/\n{2,}|\n/).map((p) => p.trim()).filter(Boolean)
    if (!paras.length) return
    if (data.script.length && !confirm('Replace the script track with every paragraph of the script?')) return
    tl.update((d) => paras.reduce<TimelineData>((acc, p) => insertScript(acc, p), { ...d, script: [] }))
  }

  // Ruler ticks
  const step = [1, 2, 5, 10, 15, 30, 60, 120, 300].find((s) => s * pps >= 70) ?? 600
  const ticks: number[] = []
  for (let t = 0; t * pps < width; t += step) ticks.push(t)

  return (
    <div className="panel-body col timeline" tabIndex={0} onKeyDown={(e) => {
      if ((e.target as HTMLElement).tagName === 'INPUT') return
      if (e.key === ' ') { e.preventDefault(); tl.setPlaying(!playing) }
      else if (e.key === 'Delete' || e.key === 'Backspace') remove()
      else if (e.key === 'ArrowLeft') tl.setPlayhead(playhead - 1 / data.fps)
      else if (e.key === 'ArrowRight') tl.setPlayhead(playhead + 1 / data.fps)
      else if (e.key === 'Home') tl.setPlayhead(0)
    }}>
      <div className="tl-bar">
        <button onClick={() => tl.setPlayhead(0)} title="To start (Home)">⏮</button>
        <button className="primary" onClick={() => tl.setPlaying(!playing)} title="Play / pause (Space)">{playing ? '⏸' : '▶'}</button>
        <span className="tl-time">{fmtTime(playhead)} / {fmtTime(total)}</span>
        <button onMouseDown={(e) => e.preventDefault()} onClick={addSelection} title="Add the text selected in the script">+ Selected text</button>
        <button onClick={addAllParagraphs} title="Fill the script track with every paragraph">Script → track</button>
        <button onClick={() => tl.update(closeGaps)} title="Remove gaps">Close gaps</button>
        <button onClick={remove} disabled={!sel} title="Delete selected (Del)">🗑</button>
        <span className="spacer" />
        <label className="small muted">Zoom <input type="range" min={2} max={200} value={pps} onChange={(e) => setPps(Number(e.target.value))} /></label>
        <div className="menu">
          <button onClick={() => setShowExport(!showExport)}>⬇ Export</button>
          {showExport && <ExportMenu title={current.title} onClose={() => setShowExport(false)} />}
        </div>
      </div>
      <div className="tl-scroll" ref={scroller} onWheel={(e) => {
        if (!e.ctrlKey && !e.metaKey) return
        e.preventDefault(); setPps((p) => Math.min(200, Math.max(2, p * (e.deltaY < 0 ? 1.15 : 0.87))))
      }}>
        <div className="tl-inner" style={{ width: width + HEAD }}>
          <div className="tl-row tl-ruler">
            <div className="tl-head" />
            <div className="tl-lane" onPointerDown={(e) => scrubFrom(e, e.currentTarget)}>
              {ticks.map((t) => <span key={t} className="tick" style={{ left: t * pps }}>{fmtTime(t).replace(/\.0$/, '')}</span>)}
            </div>
          </div>
          <div className="tl-row">
            <div className="tl-head">A-roll</div>
            <div className={`tl-lane v ${dropHint === 'v' ? 'hint' : ''}`}
              onPointerDown={(e) => { setSel(null); scrubFrom(e, e.currentTarget) }}
              onDragOver={(e) => { if (e.dataTransfer.types.includes(DND_CLIP) || e.dataTransfer.types.includes(DND_REF)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setDropHint('v') } }}
              onDragLeave={() => setDropHint(null)}
              onDrop={(e) => {
                setDropHint(null)
                const raw = e.dataTransfer.getData(DND_CLIP)
                const refRaw = e.dataTransfer.getData(DND_REF)
                if (!raw && !refRaw) return
                e.preventDefault(); e.stopPropagation()
                const t = snap(timeAt(e, e.currentTarget), edgesOf(data), 10 / pps)
                if (refRaw) {
                  const r: Ref & { in: number; out: number } = JSON.parse(refRaw)
                  tl.update((d) => { const x = ensureRefClip(d, r); return insertClip(x.data, x.clipId, r.in, r.out, t) })
                  return
                }
                const p: ClipDrag = JSON.parse(raw)
                tl.update((d) => insertClip(d, p.clipId, p.in, p.out, t))
              }}>
              {data.video.map((v) => {
                const c = byId.get(v.clipId)
                return (
                  <div key={v.id} className={`tl-item v ${sel === v.id ? 'sel' : ''}`} style={{ left: v.start * pps, width: Math.max(4, (v.out - v.in) * pps) }}
                    title={`${c?.name ?? 'missing clip'}\n${fmtTime(v.in)} → ${fmtTime(v.out)}`}
                    onPointerDown={(e) => startDrag(e, 'v', 'move', v)}>
                    {c?.thumb && <img src={c.thumb} referrerPolicy="no-referrer" alt="" draggable={false} />}
                    <span>{c?.name ?? 'missing clip'}</span>
                    <i className="h l" onPointerDown={(e) => startDrag(e, 'v', 'l', v)} />
                    <i className="h r" onPointerDown={(e) => startDrag(e, 'v', 'r', v)} />
                  </div>
                )
              })}
              {data.video.length === 0 && <span className="tl-empty muted">Drag clips from Footage or References here</span>}
            </div>
          </div>
          <div className="tl-row">
            <div className="tl-head">Script</div>
            <div className={`tl-lane s ${dropHint === 's' ? 'hint' : ''}`}
              onPointerDown={(e) => { setSel(null); scrubFrom(e, e.currentTarget) }}
              onDragOver={(e) => { if (e.dataTransfer.types.includes('text/plain') && !e.dataTransfer.types.includes(DND_CLIP) && !e.dataTransfer.types.includes(DND_REF)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setDropHint('s') } }}
              onDragLeave={() => setDropHint(null)}
              onDrop={(e) => {
                setDropHint(null)
                const text = e.dataTransfer.getData('text/plain').trim()
                if (!text) return
                e.preventDefault(); e.stopPropagation()
                const t = snap(timeAt(e, e.currentTarget), edgesOf(data), 10 / pps)
                tl.update((d) => insertScript(d, text, t))
              }}>
              {data.script.map((s) => (
                <div key={s.id} className={`tl-item s ${sel === s.id ? 'sel' : ''}`} style={{ left: s.start * pps, width: Math.max(4, s.dur * pps) }}
                  title={s.text} onPointerDown={(e) => startDrag(e, 's', 'move', s)}>
                  <span>{s.text}</span>
                  <i className="h l" onPointerDown={(e) => startDrag(e, 's', 'l', s)} />
                  <i className="h r" onPointerDown={(e) => startDrag(e, 's', 'r', s)} />
                </div>
              ))}
              {data.script.length === 0 && <span className="tl-empty muted">Select script text and drag it here</span>}
            </div>
          </div>
          <div className="tl-playhead" style={{ left: HEAD + playhead * pps }} />
        </div>
      </div>
    </div>
  )
}

function ExportMenu({ title, onClose }: { title: string; onClose: () => void }) {
  const { data } = tl.get()
  const [root, setRoot] = useState(data.mediaRoot)
  const safe = title.replace(/[^\w-]+/g, '_') || 'draft'
  return (
    <div className="menu-pop tl-export" onMouseLeave={onClose}>
      <label>Frame rate
        <select value={data.fps} onChange={(e) => tl.update((d) => ({ ...d, fps: Number(e.target.value) }))}>
          {[23.976, 24, 25, 29.97, 30, 50, 59.94, 60].map((f) => <option key={f} value={f}>{f}</option>)}
        </select>
      </label>
      <label>Footage folder on your computer <span className="muted small">(optional, e.g. G:\My Drive\Footage)</span>
        <input value={root} placeholder="Leave empty to relink in Premiere" onChange={(e) => setRoot(e.target.value)}
          onBlur={() => tl.update((d) => ({ ...d, mediaRoot: root.trim() }))} />
      </label>
      <button className="primary" disabled={!data.video.length && !data.script.length}
        onClick={() => { tl.update((d) => ({ ...d, mediaRoot: root.trim() })); download(`${safe}.xml`, toFcpXml({ ...tl.get().data, mediaRoot: root.trim() }, title)) }}>
        Premiere Pro XML (clips + script markers)
      </button>
      <button disabled={!data.script.length} onClick={() => download(`${safe}.srt`, toSrt(data), 'text/plain')}>Script as captions (.srt)</button>
      <p className="muted small">In Premiere: File → Import the .xml. If media shows offline, right-click → Link Media and point at your footage folder.</p>
    </div>
  )
}
