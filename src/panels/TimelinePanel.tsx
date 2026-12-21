import { useEffect, useRef, useState } from 'react'
import { useApp } from '../state/AppContext'
import { tl, useTimeline } from '../timeline/store'
import {
  closeGaps, copyItems, edgesOf, editPoints, insertClip, insertScript, moveScript, moveVideo, pasteAt,
  removeItems, rippleTrim, snap, splitAt, insertRef, moveRef, insertMg, insertSfx, updateMg, updateSfx, stackRows, type ClipBoard,
} from '../timeline/ops'
import { download, mgName, sfxName, toCueSheet, toFcpXml, toSrt } from '../timeline/export'
import { isPlayerMounted } from './PlayerPanel'
import { DND_REF, ensureRefClip, focusRef, refRange, type Ref } from '../refs/store'
import {
  DND_CLIP, MG_COLORS, MG_SHORT, MG_TYPES, SFX_COLORS, SFX_KINDS, SFX_SHORT, clipEnd, fmtTime, totalDuration,
  type ClipDrag, type MgType, type SfxKind, type TimelineData, type TLClip, type TLMg, type TLRef, type TLScript, type TLSfx,
} from '../timeline/types'

/** v = A-roll, s = script, r = refs, m = motion graphics, a = sound design */
type Kind = 'v' | 's' | 'r' | 'm' | 'a'
type Item = TLClip | TLScript | TLRef | TLMg | TLSfx
type DurItem = TLScript | TLRef | TLMg | TLSfx
type Drag = { mode: 'move' | 'l' | 'r'; kind: Kind; id: string; x0: number; orig: Map<string, Item> }
const listKey = (k: Kind) => ({ v: 'video', s: 'script', r: 'refs', m: 'mg', a: 'sfx' } as const)[k]
const allItems = (d: TimelineData): Item[] => [...d.video, ...d.script, ...d.refs, ...(d.mg ?? []), ...(d.sfx ?? [])]
/** Preset names offered in the MG editor (free text is allowed too). */
const MG_PRESETS = ['Photo pop-up', 'Lower third', 'Title card', 'Map zoom', 'Document highlight', 'Date card', 'Quote card', 'Glitch transition']
const PLAN_ROW = 22 // px per stacked row on the MG / sound lanes
type Menu = { x: number; y: number; t: number } | null
const HEAD = 76 // px of track header
let clipboard: ClipBoard | null = null

export function TimelinePanel() {
  const { current, scriptApi } = useApp()
  const st = useTimeline(current?.id)
  const { data, playhead, playing, rate, canUndo, canRedo } = st
  const [pps, setPps] = useState(20) // pixels per second
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [tool, setTool] = useState<'select' | 'razor'>('select')
  const [snapOn, setSnapOn] = useState(true)
  const [drag, setDrag] = useState<Drag | null>(null)
  const [menu, setMenu] = useState<Menu>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [hoverX, setHoverX] = useState<number | null>(null)
  const [showExport, setShowExport] = useState(false)
  const [dropHint, setDropHint] = useState<Kind | null>(null)
  const [inspect, setInspect] = useState<string | null>(null) // MG / sound item open in the editor
  const root = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const downX = useRef(0)
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const byId = new Map(data.clips.map((c) => [c.id, c]))
  const total = totalDuration(data)
  const [viewW, setViewW] = useState(800)
  const [, bump] = useState(0)
  const width = Math.max(total + 30, viewW / pps) * pps

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const ro = new ResizeObserver(() => setViewW(el.clientWidth - HEAD))
    ro.observe(el)
    return () => ro.disconnect()
  }, [current?.id])

  // Wall-clock playback when the Player panel is closed
  useEffect(() => {
    if (!playing || isPlayerMounted()) return
    let last = performance.now(), raf = 0
    const tick = (now: number) => {
      const s = tl.get()
      const t = s.playhead + ((now - last) / 1000) * s.rate; last = now
      if (t >= totalDuration(s.data) || t <= 0) { tl.setPlayhead(Math.max(0, Math.min(t, totalDuration(s.data)))); tl.setPlaying(false); return }
      tl.setPlayhead(t); raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, rate])

  // Keep the playhead in view while playing
  useEffect(() => {
    const el = scroller.current
    if (!el || !playing) return
    const x = playhead * pps
    if (x > el.scrollLeft + el.clientWidth - HEAD - 40 || x < el.scrollLeft) el.scrollLeft = Math.max(0, x - 40)
  }, [playhead, playing, pps])

  // Pointer drag: move (all selected) / trim edges
  useEffect(() => {
    if (!drag) return
    tl.beginGesture()
    const tol = 8 / pps
    const move = (e: PointerEvent) => {
      const dt = (e.clientX - drag.x0) / pps
      const edges = snapOn ? edgesOf(tl.get().data, drag.id, tl.get().playhead).filter((t) => {
        // don't snap to items being moved
        for (const o of drag.orig.values()) if (t === o.start) return false
        return true
      }) : []
      const sn = (t: number) => (snapOn ? snap(t, edges, tol) : t)
      tl.update((d) => {
        if (drag.mode === 'move') {
          // snap the grabbed item, then move the whole selection by the same amount
          const g = drag.orig.get(drag.id)!
          const gLen = 'dur' in g ? g.dur : g.out - g.in
          let s = sn(g.start + dt)
          if (s === g.start + dt) s = sn(g.start + dt + gLen) - gLen
          const minStart = Math.min(...[...drag.orig.values()].map((o) => o.start))
          const delta = Math.max(s - g.start, -minStart)
          return {
            ...d,
            video: d.video.map((x) => { const o = drag.orig.get(x.id) as TLClip | undefined; return o ? { ...o, start: o.start + delta } : x }),
            script: d.script.map((x) => { const o = drag.orig.get(x.id) as TLScript | undefined; return o ? { ...o, start: o.start + delta } : x }),
            refs: d.refs.map((x) => { const o = drag.orig.get(x.id) as TLRef | undefined; return o ? { ...o, start: o.start + delta } : x }),
            mg: (d.mg ?? []).map((x) => { const o = drag.orig.get(x.id) as TLMg | undefined; return o ? { ...o, start: o.start + delta } : x }),
            sfx: (d.sfx ?? []).map((x) => { const o = drag.orig.get(x.id) as TLSfx | undefined; return o ? { ...o, start: o.start + delta } : x }),
          }
        }
        if (drag.kind === 'v') {
          const o = drag.orig.get(drag.id) as TLClip
          const src = byId.get(o.clipId)?.duration ?? Infinity
          let n: TLClip
          if (drag.mode === 'l') {
            const s = sn(o.start + dt)
            const inS = Math.min(Math.max(0, o.in - o.start, o.in + (s - o.start)), o.out - 0.2)
            n = { ...o, in: inS, start: o.start + (inS - o.in) }
          } else {
            const end = sn(clipEnd(o) + dt)
            n = { ...o, out: Math.min(src, Math.max(o.in + 0.2, o.out + (end - clipEnd(o)))) }
          }
          return { ...d, video: d.video.map((x) => (x.id === o.id ? n : x)) }
        }
        const o = drag.orig.get(drag.id) as DurItem
        let n: DurItem
        if (drag.mode === 'l') { const s = Math.min(Math.max(0, sn(o.start + dt)), o.start + o.dur - 0.3); n = { ...o, start: s, dur: o.dur + (o.start - s) } }
        else n = { ...o, dur: Math.max(0.3, sn(o.start + o.dur + dt) - o.start) }
        const key = listKey(drag.kind) as 'script' | 'refs' | 'mg' | 'sfx'
        return { ...d, [key]: ((d[key] ?? []) as DurItem[]).map((x) => (x.id === o.id ? n : x)) }
      })
    }
    const up = () => {
      tl.update((d) => {
        let out = d
        const ids = drag.mode === 'move' ? [...drag.orig.keys()] : [drag.id]
        for (const id of ids) {
          const c = out.video.find((x) => x.id === id)
          if (c) { out = moveVideo(out, c); continue }
          const s = out.script.find((x) => x.id === id)
          if (s) { out = moveScript(out, s); continue }
          const r = out.refs.find((x) => x.id === id)
          if (r) out = moveRef(out, r)
        }
        return out
      })
      tl.endGesture()
      setDrag(null)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up, { once: true })
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
  }, [drag, pps, snapOn])

  if (!current) return <div className="panel-body pad"><p className="muted">Open or upload a script first.</p></div>

  /* ---------- helpers ---------- */
  const timeAt = (e: { clientX: number }, el: HTMLElement) => Math.max(0, (e.clientX - el.getBoundingClientRect().left) / pps)
  const mgs = data.mg ?? [], sfxs = data.sfx ?? []
  const locked = (k: Kind) => ({ v: data.vLocked, s: data.sLocked, r: data.rLocked, m: data.mLocked, a: data.aLocked })[k]
  const kindOf = (id: string): Kind | null =>
    data.video.some((x) => x.id === id) ? 'v' : data.script.some((x) => x.id === id) ? 's' : data.refs.some((x) => x.id === id) ? 'r'
      : mgs.some((x) => x.id === id) ? 'm' : sfxs.some((x) => x.id === id) ? 'a' : null
  const isPlan = (id: string) => { const k = kindOf(id); return k === 'm' || k === 'a' }
  const planSel = sel.size === 1 && isPlan([...sel][0]) ? [...sel][0] : null
  const editable = (ids: Set<string>) => new Set([...ids].filter((id) => { const k = kindOf(id); return k && !locked(k) }))
  const focus = () => root.current?.focus({ preventScroll: true })

  const onItemDown = (e: React.PointerEvent, kind: Kind, mode: Drag['mode'], item: Item) => {
    if (e.button !== 0) return
    e.stopPropagation(); e.preventDefault(); focus(); setMenu(null)
    if (tool === 'razor' && !locked(kind)) {
      const lane = (e.currentTarget as HTMLElement).closest('.tl-lane') as HTMLElement
      let t = timeAt(e, lane)
      if (snapOn) t = snap(t, [playhead], 6 / pps)
      tl.update((d) => splitAt(d, t, new Set([item.id])))
      return
    }
    let next = sel
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      next = new Set(sel); next.has(item.id) ? next.delete(item.id) : next.add(item.id)
      setSel(next); return
    }
    if (!sel.has(item.id)) { next = new Set([item.id]); setSel(next) }
    if (inspect && (kind === 'm' || kind === 'a')) setInspect(item.id) // editor follows the clicked item
    if (locked(kind)) return
    const ids = mode === 'move' ? editable(next) : new Set([item.id])
    const orig = new Map<string, Item>()
    for (const x of allItems(data)) if (ids.has(x.id)) orig.set(x.id, x)
    if (!orig.has(item.id)) return
    setDrag({ mode, kind, id: item.id, x0: e.clientX, orig })
  }
  const scrubFrom = (e: React.PointerEvent, el: HTMLElement) => {
    if (e.button !== 0) return
    focus(); setMenu(null)
    tl.setPlayhead(timeAt(e, el))
    const mv = (ev: PointerEvent) => tl.setPlayhead(timeAt(ev, el))
    window.addEventListener('pointermove', mv)
    window.addEventListener('pointerup', () => window.removeEventListener('pointermove', mv), { once: true })
  }

  /** Empty lane: click = move playhead, drag = marquee-select (Shift/Ctrl adds to the selection). */
  const laneDown = (e: React.PointerEvent, lane: HTMLElement) => {
    if (e.button !== 0) return
    focus(); setMenu(null)
    const ir = inner.current!.getBoundingClientRect()
    const x0 = e.clientX - ir.left, y0 = e.clientY - ir.top
    const base = e.shiftKey || e.ctrlKey || e.metaKey ? new Set(sel) : new Set<string>()
    let moved = false
    const mv = (ev: PointerEvent) => {
      const r = inner.current!.getBoundingClientRect()
      const x1 = ev.clientX - r.left, y1 = ev.clientY - r.top
      if (!moved && Math.hypot(x1 - x0, y1 - y0) < 5) return
      moved = true
      setBox({ x0, y0, x1, y1 })
      const t0 = (Math.min(x0, x1) - HEAD) / pps, t1 = (Math.max(x0, x1) - HEAD) / pps
      const top = Math.min(y0, y1), bot = Math.max(y0, y1)
      const rowHit = (cls: string) => {
        const l = inner.current!.querySelector(cls)?.getBoundingClientRect()
        return !!l && bot >= l.top - r.top && top <= l.bottom - r.top
      }
      const d = tl.get().data
      const next = new Set(base)
      if (rowHit('.tl-lane.v')) d.video.forEach((c) => { if (clipEnd(c) > t0 && c.start < t1) next.add(c.id) })
      if (rowHit('.tl-lane.s')) d.script.forEach((x) => { if (x.start + x.dur > t0 && x.start < t1) next.add(x.id) })
      if (rowHit('.tl-lane.r')) d.refs.forEach((x) => { if (x.start + x.dur > t0 && x.start < t1) next.add(x.id) })
      if (rowHit('.tl-lane.m')) (d.mg ?? []).forEach((x) => { if (x.start + x.dur > t0 && x.start < t1) next.add(x.id) })
      if (rowHit('.tl-lane.a')) (d.sfx ?? []).forEach((x) => { if (x.start + x.dur > t0 && x.start < t1) next.add(x.id) })
      setSel(next)
    }
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', mv)
      setBox(null)
      if (!moved) { if (!base.size) setSel(new Set()); tl.setPlayhead(timeAt(ev, lane)) }
    }
    window.addEventListener('pointermove', mv)
    window.addEventListener('pointerup', up, { once: true })
  }

  /* ---------- commands ---------- */
  const cmd = {
    undo: () => { tl.undo(); setSel(new Set()) },
    redo: () => { tl.redo(); setSel(new Set()) },
    split: () => {
      const ids = editable(sel)
      // nothing selected: cut every unlocked item under the playhead
      const target = ids.size ? ids : new Set([
        ...(data.vLocked ? [] : data.video), ...(data.sLocked ? [] : data.script), ...(data.rLocked ? [] : data.refs),
        ...(data.mLocked ? [] : mgs), ...(data.aLocked ? [] : sfxs),
      ].map((x) => x.id))
      tl.update((d) => splitAt(d, playhead, target))
    },
    del: (ripple: boolean) => {
      const ids = editable(sel)
      if (!ids.size) return
      tl.update((d) => removeItems(d, ids, ripple)); setSel(new Set())
      if (inspect && ids.has(inspect)) setInspect(null)
    },
    copy: () => { const cb = copyItems(data, sel); if (cb) { clipboard = cb; bump((n) => n + 1) } },
    cut: () => { cmd.copy(); cmd.del(true) },
    paste: () => {
      if (!clipboard) return
      const cb = {
        video: data.vLocked ? [] : clipboard.video, script: data.sLocked ? [] : clipboard.script, refs: data.rLocked ? [] : clipboard.refs ?? [],
        mg: data.mLocked ? [] : clipboard.mg ?? [], sfx: data.aLocked ? [] : clipboard.sfx ?? [],
      }
      let ids: string[] = []
      tl.update((d) => { const r = pasteAt(d, cb, playhead); ids = r.ids; return r.data })
      setSel(new Set(ids))
    },
    duplicate: () => {
      const cb = copyItems(data, sel)
      if (!cb) return
      const items = allItems(data).filter((x) => sel.has(x.id))
      const end = Math.max(...items.map((x) => x.start + ('dur' in x ? x.dur : x.out - x.in)))
      let ids: string[] = []
      tl.update((d) => { const r = pasteAt(d, cb, end); ids = r.ids; return r.data })
      setSel(new Set(ids))
    },
    selectAll: () => setSel(new Set(allItems(data).map((x) => x.id))),
    trim: (side: 'start' | 'end') => {
      if (data.vLocked) return
      let ph = playhead
      tl.update((d) => { const r = rippleTrim(d, playhead, side); ph = r.playhead; return r.data })
      tl.setPlayhead(ph)
    },
    jump: (dir: 1 | -1) => {
      const pts = editPoints(data)
      const t = dir > 0 ? pts.find((p) => p > playhead + 1e-3) : [...pts].reverse().find((p) => p < playhead - 1e-3)
      if (t !== undefined) tl.setPlayhead(t)
    },
    shuttle: (dir: 1 | -1) => {
      if (playing && Math.sign(rate) === dir) tl.setPlaying(true, Math.max(-8, Math.min(8, rate * 2)))
      else tl.setPlaying(true, dir)
    },
    zoom: (f: number) => setPps((p) => Math.min(300, Math.max(1, p * f))),
    fit: () => setPps(Math.min(300, Math.max(1, (viewW - 20) / Math.max(total, 1)))),
  }

  /** Add an MG / sound item at the playhead and open it in the editor. */
  const addPlan = (k: 'm' | 'a') => {
    if (locked(k)) return
    let id = ''
    tl.update((d) => { const r = k === 'm' ? insertMg(d, playhead) : insertSfx(d, playhead); id = r.id; return r.data })
    setSel(new Set([id])); setInspect(id)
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

  const onKey = (e: React.KeyboardEvent) => {
    const tg = e.target as HTMLElement
    if (tg.tagName === 'INPUT' || tg.tagName === 'TEXTAREA' || tg.tagName === 'SELECT') return
    const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase()
    const run = (f: () => void) => { e.preventDefault(); f() }
    if (mod && k === 'z') run(e.shiftKey ? cmd.redo : cmd.undo)
    else if (mod && k === 'y') run(cmd.redo)
    else if (mod && k === 'c') run(cmd.copy)
    else if (mod && k === 'x') run(cmd.cut)
    else if (mod && k === 'v') run(cmd.paste)
    else if (mod && k === 'd') run(cmd.duplicate)
    else if (mod && k === 'a') run(cmd.selectAll)
    else if (mod && k === 'k') run(cmd.split)
    else if (mod) return
    else if (k === ' ') run(() => tl.setPlaying(!playing))
    else if (k === 'delete' || k === 'backspace') run(() => cmd.del(e.shiftKey))
    else if (k === 'v') setTool('select')
    else if (k === 'c') setTool('razor')
    else if (k === 's') setSnapOn((x) => !x)
    else if (k === 'j') cmd.shuttle(-1)
    else if (k === 'k') tl.setPlaying(false)
    else if (k === 'l') cmd.shuttle(1)
    else if (k === 'q') cmd.trim('start')
    else if (k === 'w') cmd.trim('end')
    else if (k === 'arrowleft') run(() => tl.setPlayhead(playhead - (e.shiftKey ? 1 : 1 / data.fps)))
    else if (k === 'arrowright') run(() => tl.setPlayhead(playhead + (e.shiftKey ? 1 : 1 / data.fps)))
    else if (k === 'arrowup') run(() => cmd.jump(-1))
    else if (k === 'arrowdown') run(() => cmd.jump(1))
    else if (k === 'home') tl.setPlayhead(0)
    else if (k === 'end') tl.setPlayhead(total)
    else if (k === '=' || k === '+') cmd.zoom(1.25)
    else if (k === '-') cmd.zoom(0.8)
    else if (k === '\\') cmd.fit()
    else if (k === 'escape') { setSel(new Set()); setMenu(null) }
  }

  // Ruler ticks
  const step = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find((s) => s * pps >= 70) ?? 1200
  const ticks: number[] = []
  for (let t = 0; t * pps < width; t += step) ticks.push(t)
  const hasSel = sel.size > 0
  const B = (label: string, title: string, f: () => void, opts: { on?: boolean; off?: boolean } = {}) => (
    <button className={opts.on ? 'on' : ''} disabled={opts.off} title={title} onMouseDown={(e) => e.preventDefault()} onClick={() => { f(); focus() }}>{label}</button>
  )

  // Overlapping MG / sound items are stacked in sub-rows of their lane
  const mgStack = stackRows(mgs), sfxStack = stackRows(sfxs)
  const laneH = (rows: number) => Math.max(56, rows * PLAN_ROW + 8)

  const item = (kind: Kind, x: Item) => {
    const isV = kind === 'v', isR = kind === 'r', isM = kind === 'm', isA = kind === 'a'
    const v = x as TLClip, s = x as TLScript, rf = x as TLRef, m = x as TLMg, a = x as TLSfx
    const len = isV ? v.out - v.in : s.dur
    const c = isV ? byId.get(v.clipId) : undefined
    const label = isV ? c?.name ?? 'missing clip' : isR ? (rf.tags.length ? rf.tags.map((t) => '#' + t).join(' ') : rf.title)
      : isM ? [MG_SHORT[m.type] ?? 'MG', m.text || m.preset].filter(Boolean).join(' · ')
      : isA ? [SFX_SHORT[a.kind] ?? 'SFX', a.desc].filter(Boolean).join(' · ') : s.text
    const planTitle = isM ? [mgName(m), m.text && `Text: ${m.text}`, m.notes, m.asset && `Asset: ${m.asset}`]
      : isA ? [sfxName(a), a.notes, a.asset && `Asset: ${a.asset}`] : []
    const st = isM || isA ? (isM ? mgStack : sfxStack) : null
    const rowH = st ? (laneH(st.rows) - 8) / st.rows : 0
    const style: React.CSSProperties = { left: x.start * pps, width: Math.max(3, len * pps) }
    if (st) {
      Object.assign(style, { top: 4 + (st.row.get(x.id) ?? 0) * rowH, height: rowH - 2, bottom: 'auto', '--c': isM ? MG_COLORS[m.type] ?? '#ccc' : SFX_COLORS[a.kind] ?? '#ccc' })
    }
    return (
      <div key={x.id} className={`tl-item ${kind} ${sel.has(x.id) ? 'sel' : ''} ${tool === 'razor' ? 'razor' : ''}`}
        style={style}
        title={isV ? `${label}\nSource ${fmtTime(v.in)} → ${fmtTime(v.out)} · ${fmtTime(len)}` : isR ? `${rf.title}\n${label}\nClick to open in References`
          : st ? `${planTitle.filter(Boolean).join('\n')}\n${fmtTime(x.start)} · ${fmtTime(len)} — double-click to edit` : s.text}
        onPointerDown={(e) => { downX.current = e.clientX; onItemDown(e, kind, 'move', x) }}
        onClick={(e) => { if (isR && tool === 'select' && Math.abs(e.clientX - downX.current) < 4 && !e.shiftKey && !e.ctrlKey && !e.metaKey) focusRef(rf.refId) }}
        onDoubleClick={() => { if (kind === 's' && !locked('s')) setEditing(x.id); if (isM || isA) setInspect(x.id) }}
        onContextMenu={(e) => {
          e.preventDefault(); e.stopPropagation()
          if (!sel.has(x.id)) setSel(new Set([x.id]))
          const lane = (e.currentTarget as HTMLElement).closest('.tl-lane') as HTMLElement
          const r = root.current!.getBoundingClientRect()
          setMenu({ x: Math.min(e.clientX - r.left, r.width - 180), y: Math.max(0, Math.min(e.clientY - r.top, r.height - 300)), t: timeAt(e, lane) })
        }}>
        {isV && c?.thumb && <img src={c.thumb} referrerPolicy="no-referrer" alt="" draggable={false} />}
        {editing === x.id ? (
          <textarea autoFocus defaultValue={s.text} onPointerDown={(e) => e.stopPropagation()}
            onBlur={(e) => { const t = e.target.value.trim(); setEditing(null); if (t && t !== s.text) tl.update((d) => ({ ...d, script: d.script.map((y) => (y.id === s.id ? { ...y, text: t } : y)) })) }}
            onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey) (e.target as HTMLTextAreaElement).blur(); if (e.key === 'Escape') setEditing(null) }} />
        ) : <span>{label}</span>}
        <i className="h l" onPointerDown={(e) => onItemDown(e, kind, 'l', x)} />
        <i className="h r" onPointerDown={(e) => onItemDown(e, kind, 'r', x)} />
      </div>
    )
  }


  return (
    <div ref={root} className="panel-body col timeline" tabIndex={0} onKeyDown={onKey} onClick={() => menu && setMenu(null)}>
      <div className="tl-bar">
        <div className="grp">
          {B('Select', 'Select tool (V): click, Shift-click or drag a box to select several', () => setTool('select'), { on: tool === 'select' })}
          {B('Razor', 'Razor tool (C): click a clip to cut it', () => setTool('razor'), { on: tool === 'razor' })}
        </div>
        <div className="grp">
          {B('↶', 'Undo (Ctrl+Z)', cmd.undo, { off: !canUndo })}
          {B('↷', 'Redo (Ctrl+Shift+Z)', cmd.redo, { off: !canRedo })}
        </div>
        <div className="grp">
          {B('⏮', 'Previous edit (↑)', () => cmd.jump(-1))}
          <button className="primary" onMouseDown={(e) => e.preventDefault()} onClick={() => { tl.setPlaying(!playing); focus() }} title="Play / pause (Space, J K L)">{playing ? '⏸' : '▶'}</button>
          {B('⏭', 'Next edit (↓)', () => cmd.jump(1))}
          <span className="tl-time">{fmtTime(playhead)} / {fmtTime(total)}{playing && rate !== 1 ? ` · ${rate}×` : ''}</span>
          {sel.size > 1 && <span className="sel-count">{sel.size} selected</span>}
        </div>
        <div className="grp">
          {B('Cut at playhead', 'Split selected clips (or everything) at the playhead (Ctrl+K)', cmd.split)}
          {B('Copy', 'Copy (Ctrl+C)', cmd.copy, { off: !hasSel })}
          {B('Paste', 'Paste at playhead (Ctrl+V)', cmd.paste, { off: !clipboard })}
          {B('Duplicate', 'Duplicate after selection (Ctrl+D)', cmd.duplicate, { off: !hasSel })}
          {B('Delete', 'Delete, leave gap (Del)', () => cmd.del(false), { off: !hasSel })}
          {B('Ripple delete', 'Delete and close the gap (Shift+Del)', () => cmd.del(true), { off: !hasSel })}
          {B('Close gaps', 'Remove all gaps', () => tl.update(closeGaps))}
        </div>
        <div className="grp">
          {B('+ Selected text', 'Add the text selected in the script', addSelection)}
          {B('Script → track', 'Fill the script track with every paragraph', addAllParagraphs)}
        </div>
        <div className="grp">
          {B('+ MG', 'Add a motion-graphics item at the playhead and edit it', () => addPlan('m'), { off: !!data.mLocked })}
          {B('+ Sound', 'Add a sound-design item (SFX / music) at the playhead and edit it', () => addPlan('a'), { off: !!data.aLocked })}
          {B('Edit', 'Edit the selected MG / sound item (or double-click it)', () => planSel && setInspect(planSel), { off: !planSel, on: !!inspect })}
        </div>
        <span className="spacer" />
        <div className="grp">
          {B('Snap', 'Snapping (S)', () => setSnapOn(!snapOn), { on: snapOn })}
          {B('−', 'Zoom out (-)', () => cmd.zoom(0.8))}
          <input type="range" min={1} max={300} value={pps} onChange={(e) => setPps(Number(e.target.value))} title="Zoom (Ctrl+wheel)" />
          {B('+', 'Zoom in (=)', () => cmd.zoom(1.25))}
          {B('Fit', 'Zoom to fit (\\)', cmd.fit)}
        </div>
        <div className="menu">
          <button onClick={() => setShowExport(!showExport)}>Export</button>
          {showExport && <ExportMenu title={current.title} onClose={() => setShowExport(false)} />}
        </div>
        <ShortcutHelp />
      </div>
      <div className="tl-scroll" ref={scroller} onWheel={(e) => {
        if (!e.ctrlKey && !e.metaKey) return
        e.preventDefault(); cmd.zoom(e.deltaY < 0 ? 1.15 : 0.87)
      }}>
        <div className="tl-inner" ref={inner} style={{ width: width + HEAD }}>
          <div className="tl-row tl-ruler">
            <div className="tl-head" />
            <div className="tl-lane" onPointerDown={(e) => scrubFrom(e, e.currentTarget)}>
              {ticks.map((t) => <span key={t} className="tick" style={{ left: t * pps }}>{fmtTime(t).replace(/\.0$/, '')}</span>)}
            </div>
          </div>
          <div className="tl-row">
            <div className="tl-head">
              <span>A-roll</span>
              <span className="trk-btns">
                <button className={data.vMuted ? 'on' : ''} title="Mute audio" onClick={() => tl.update((d) => ({ ...d, vMuted: !d.vMuted }))}>M</button>
                <button className={data.vLocked ? 'on' : ''} title="Lock track" onClick={() => tl.update((d) => ({ ...d, vLocked: !d.vLocked }))}>L</button>
              </span>
            </div>
            <div className={`tl-lane v ${dropHint === 'v' ? 'hint' : ''} ${data.vLocked ? 'locked' : ''}`}
              onPointerDown={(e) => laneDown(e, e.currentTarget)}
              onPointerMove={(e) => tool === 'razor' && setHoverX(timeAt(e, e.currentTarget) * pps)}
              onPointerLeave={() => setHoverX(null)}
              onDragOver={(e) => { if (!data.vLocked && (e.dataTransfer.types.includes(DND_CLIP) || e.dataTransfer.types.includes(DND_REF))) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setDropHint('v') } }}
              onDragLeave={() => setDropHint(null)}
              onDrop={(e) => {
                setDropHint(null)
                const raw = e.dataTransfer.getData(DND_CLIP)
                const refRaw = e.dataTransfer.getData(DND_REF)
                if (!raw && !refRaw) return
                e.preventDefault(); e.stopPropagation()
                const t = snapOn ? snap(timeAt(e, e.currentTarget), edgesOf(data, undefined, playhead), 10 / pps) : timeAt(e, e.currentTarget)
                if (refRaw) {
                  const r: Ref & { in: number; out: number } = JSON.parse(refRaw)
                  // YouTube can't play inside the timeline: put it on the Refs track instead
                  if (r.source === 'youtube') tl.update((d) => insertRef(d, { refId: r.id, title: r.title, tags: r.tags, dur: Math.max(1, Math.min(60, r.out - r.in)) }, t))
                  else tl.update((d) => { const x = ensureRefClip(d, r); return insertClip(x.data, x.clipId, r.in, r.out, t) })
                  return
                }
                const p: ClipDrag = JSON.parse(raw)
                tl.update((d) => insertClip(d, p.clipId, p.in, p.out, t))
              }}>
              {data.video.map((v) => item('v', v))}
              {data.video.length === 0 && <span className="tl-empty muted">Drag clips from Footage or References here</span>}
              {hoverX !== null && <div className="razor-line" style={{ left: hoverX }} />}
            </div>
          </div>
          <div className="tl-row">
            <div className="tl-head">
              <span>Script</span>
              <span className="trk-btns">
                <button className={data.sLocked ? 'on' : ''} title="Lock track" onClick={() => tl.update((d) => ({ ...d, sLocked: !d.sLocked }))}>L</button>
              </span>
            </div>
            <div className={`tl-lane s ${dropHint === 's' ? 'hint' : ''} ${data.sLocked ? 'locked' : ''}`}
              onPointerDown={(e) => laneDown(e, e.currentTarget)}
              onDragOver={(e) => { if (!data.sLocked && e.dataTransfer.types.includes('text/plain') && !e.dataTransfer.types.includes(DND_CLIP) && !e.dataTransfer.types.includes(DND_REF)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setDropHint('s') } }}
              onDragLeave={() => setDropHint(null)}
              onDrop={(e) => {
                setDropHint(null)
                const text = e.dataTransfer.getData('text/plain').trim()
                if (!text) return
                e.preventDefault(); e.stopPropagation()
                const t = snapOn ? snap(timeAt(e, e.currentTarget), edgesOf(data, undefined, playhead), 10 / pps) : timeAt(e, e.currentTarget)
                tl.update((d) => insertScript(d, text, t))
              }}>
              {data.script.map((s) => item('s', s))}
              {data.script.length === 0 && <span className="tl-empty muted">Select script text and drag it here · double-click a block to edit its text</span>}
            </div>
          </div>
          <div className="tl-row">
            <div className="tl-head">
              <span>Refs</span>
              <span className="trk-btns">
                <button className={data.rLocked ? 'on' : ''} title="Lock track" onClick={() => tl.update((d) => ({ ...d, rLocked: !d.rLocked }))}>L</button>
              </span>
            </div>
            <div className={`tl-lane r ${dropHint === 'r' ? 'hint' : ''} ${data.rLocked ? 'locked' : ''}`}
              onPointerDown={(e) => laneDown(e, e.currentTarget)}
              onDragOver={(e) => { if (!data.rLocked && e.dataTransfer.types.includes(DND_REF)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setDropHint('r') } }}
              onDragLeave={() => setDropHint(null)}
              onDrop={(e) => {
                setDropHint(null)
                const raw = e.dataTransfer.getData(DND_REF)
                if (!raw) return
                e.preventDefault(); e.stopPropagation()
                const r: Ref = JSON.parse(raw)
                const rg = refRange(r)
                const t = snapOn ? snap(timeAt(e, e.currentTarget), edgesOf(data, undefined, playhead), 10 / pps) : timeAt(e, e.currentTarget)
                tl.update((d) => insertRef(d, { refId: r.id, title: r.title, tags: r.tags, dur: Math.max(1, Math.min(60, rg.out - rg.in)) }, t))
              }}>
              {data.refs.map((r) => item('r', r))}
              {data.refs.length === 0 && <span className="tl-empty muted">Drag references here · click a block to open it in References</span>}
            </div>
          </div>
          <div className="tl-row" style={{ height: laneH(mgStack.rows) }}>
            <div className="tl-head">
              <span>MG</span>
              <span className="trk-btns">
                <button className={data.mLocked ? 'on' : ''} title="Lock track" onClick={() => tl.update((d) => ({ ...d, mLocked: !d.mLocked }))}>L</button>
              </span>
            </div>
            <div className={`tl-lane m ${dropHint === 'm' ? 'hint' : ''} ${data.mLocked ? 'locked' : ''}`}
              onPointerDown={(e) => laneDown(e, e.currentTarget)}
              onDragOver={(e) => { if (!data.mLocked && e.dataTransfer.types.includes('text/plain') && !e.dataTransfer.types.includes(DND_CLIP) && !e.dataTransfer.types.includes(DND_REF)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setDropHint('m') } }}
              onDragLeave={() => setDropHint(null)}
              onDrop={(e) => {
                setDropHint(null)
                const text = e.dataTransfer.getData('text/plain').trim()
                if (!text) return
                e.preventDefault(); e.stopPropagation()
                const t = snapOn ? snap(timeAt(e, e.currentTarget), edgesOf(data, undefined, playhead), 10 / pps) : timeAt(e, e.currentTarget)
                let id = ''
                tl.update((d) => { const r = insertMg(d, t, { type: 'Quote card', text }); id = r.id; return r.data })
                setSel(new Set([id])); setInspect(id)
              }}>
              {mgs.map((x) => item('m', x))}
              {mgs.length === 0 && <span className="tl-empty muted">Motion graphics plan · “+ MG” adds one at the playhead · drop script text here for a quote card</span>}
            </div>
          </div>
          <div className="tl-row" style={{ height: laneH(sfxStack.rows) }}>
            <div className="tl-head">
              <span>Sound</span>
              <span className="trk-btns">
                <button className={data.aLocked ? 'on' : ''} title="Lock track" onClick={() => tl.update((d) => ({ ...d, aLocked: !d.aLocked }))}>L</button>
              </span>
            </div>
            <div className={`tl-lane a ${data.aLocked ? 'locked' : ''}`} onPointerDown={(e) => laneDown(e, e.currentTarget)}>
              {sfxs.map((x) => item('a', x))}
              {sfxs.length === 0 && <span className="tl-empty muted">Sound design plan (SFX, music, ambience, risers, drops) · “+ Sound” adds one at the playhead</span>}
            </div>
          </div>
          <div className="tl-playhead" style={{ left: HEAD + playhead * pps }} />
          {box && <div className="marquee" style={{ left: Math.min(box.x0, box.x1), top: Math.min(box.y0, box.y1), width: Math.abs(box.x1 - box.x0), height: Math.abs(box.y1 - box.y0) }} />}
        </div>
      </div>
      {menu && (
        <div className="menu-pop tl-ctx" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()}>
          {[
            ...(planSel ? [['Edit details…', () => setInspect(planSel)]] : []),
            ['Cut here', () => tl.update((d) => splitAt(d, menu.t, editable(sel)))],
            ['Copy', cmd.copy], ['Cut', cmd.cut], ['Duplicate', cmd.duplicate],
            ['Paste at playhead', cmd.paste],
            ['Delete', () => cmd.del(false)], ['Ripple delete', () => cmd.del(true)],
          ].map(([l, f]) => <button key={l as string} onClick={() => { (f as () => void)(); setMenu(null); focus() }}>{l as string}</button>)}
        </div>
      )}
      {inspect && (mgs.some((x) => x.id === inspect) || sfxs.some((x) => x.id === inspect)) && (
        <PlanEditor key={inspect} id={inspect} data={data} locked={!!(kindOf(inspect) === 'm' ? data.mLocked : data.aLocked)}
          onClose={() => { setInspect(null); focus() }}
          onDelete={() => { tl.update((d) => removeItems(d, new Set([inspect]), false)); setSel(new Set()); setInspect(null); focus() }} />
      )}
    </div>
  )
}

function ShortcutHelp() {
  const [open, setOpen] = useState(false)
  const rows = [
    ['Space / J K L', 'Play-pause / reverse, stop, forward (tap again for 2×, 4×, 8×)'],
    ['V / C', 'Select tool / Razor tool'], ['Ctrl+K', 'Cut at playhead'],
    ['Q / W', 'Ripple trim clip start / end to playhead'],
    ['Del / Shift+Del', 'Delete / Ripple delete'], ['Ctrl+C / X / V / D', 'Copy / Cut / Paste / Duplicate'],
    ['Ctrl+Z / Ctrl+Shift+Z', 'Undo / Redo'], ['Ctrl+A, Shift-click, drag box', 'Select all / add to selection / marquee select'],
    ['← → (Shift)', 'Step 1 frame (1 s)'], ['↑ ↓', 'Previous / next edit'], ['Home / End', 'Start / end'],
    ['S', 'Snapping on/off'], ['= / - / \\', 'Zoom in / out / fit (Ctrl+wheel)'],
    ['Drag edges', 'Trim · drag body to move · double-click script to edit · right-click for menu'],
    ['Click a ref block', 'Open and play it in References'],
    ['+ MG / + Sound', 'Plan a motion graphic / sound cue at the playhead · double-click one to edit'],
  ]
  return (
    <div className="menu">
      <button onClick={() => setOpen(!open)} title="Keyboard shortcuts">?</button>
      {open && (
        <div className="menu-pop tl-keys" onMouseLeave={() => setOpen(false)}>
          {rows.map(([k, v]) => <div key={k}><kbd>{k}</kbd><span>{v}</span></div>)}
        </div>
      )}
    </div>
  )
}

const PH_KEY = 'draftmaker:export:placeholders'

/** Side form for one MG / sound item. Text fields save on blur (one undo step per field). */
function PlanEditor({ id, data, locked, onClose, onDelete }: { id: string; data: TimelineData; locked: boolean; onClose: () => void; onDelete: () => void }) {
  const m = (data.mg ?? []).find((x) => x.id === id)
  const a = (data.sfx ?? []).find((x) => x.id === id)
  const it = m ?? a
  if (!it) return null
  const set = (patch: Partial<TLMg> & Partial<TLSfx>) => {
    if (locked) return
    tl.update((d) => (m ? updateMg(d, id, patch as Partial<TLMg>) : updateSfx(d, id, patch as Partial<TLSfx>)))
  }
  const txt = (label: string, key: 'text' | 'desc' | 'preset' | 'asset' | 'notes', ph = '', area = false) => {
    const val = ((it as unknown as Record<string, string | undefined>)[key]) ?? ''
    const commit = (v: string) => { if (v !== val) set({ [key]: key === 'preset' || key === 'asset' ? v.trim() || undefined : v }) }
    return (
      <label>{label}
        {area
          ? <textarea rows={3} defaultValue={val} placeholder={ph} disabled={locked} onBlur={(e) => commit(e.target.value)} />
          : <input defaultValue={val} placeholder={ph} disabled={locked} list={key === 'preset' ? 'mg-presets' : undefined}
              onBlur={(e) => commit(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />}
      </label>
    )
  }
  const num = (label: string, key: 'start' | 'dur') => (
    <label>{label}
      <input type="number" step={0.1} min={key === 'dur' ? 0.1 : 0} defaultValue={Number(it[key].toFixed(2))} disabled={locked}
        onBlur={(e) => { const n = Number(e.target.value); if (isFinite(n) && Math.abs(n - it[key]) > 1e-3) set({ [key]: Math.max(key === 'dur' ? 0.1 : 0, n) }) }}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
    </label>
  )
  const color = m ? MG_COLORS[m.type] : SFX_COLORS[a!.kind]
  return (
    <div className="plan-editor" style={{ '--c': color } as React.CSSProperties} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      <div className="pe-head">
        <b>{m ? 'Motion graphic' : 'Sound design'}</b>
        {locked && <span className="muted small">track locked</span>}
        <span className="spacer" />
        <button title="Close" onClick={onClose}>×</button>
      </div>
      {m ? (
        <label>Type
          <select value={m.type} disabled={locked} onChange={(e) => set({ type: e.target.value as MgType })}>
            {MG_TYPES.map((t) => <option key={t}>{t}</option>)}
          </select>
        </label>
      ) : (
        <label>Kind
          <select value={a!.kind} disabled={locked} onChange={(e) => set({ kind: e.target.value as SfxKind })}>
            {SFX_KINDS.map((t) => <option key={t}>{t}</option>)}
          </select>
        </label>
      )}
      {/* keyed on timing so the fields refresh after a drag / trim on the timeline */}
      <div className="pe-row" key={`${it.start}:${it.dur}`}>{num('Start (s)', 'start')}{num('Duration (s)', 'dur')}</div>
      {m ? <>
        {txt('On-screen text / content', 'text', 'e.g. 14 March 2009 — Ludhiana', true)}
        {txt('AE preset', 'preset', 'e.g. Photo pop-up')}
        <datalist id="mg-presets">{MG_PRESETS.map((p) => <option key={p} value={p} />)}</datalist>
        {txt('Asset link', 'asset', 'Drive link or file name')}
      </> : <>
        {txt('Description', 'desc', 'e.g. camera shutter, low drone')}
        {txt('Asset link / library file', 'asset', 'e.g. SFX/Whoosh_03.wav')}
      </>}
      {txt('Notes', 'notes', 'For the editor', true)}
      <div className="pe-foot">
        <span className="muted small">{fmtTime(it.start)} → {fmtTime(it.start + it.dur)}</span>
        <span className="spacer" />
        <button className="ghost danger" disabled={locked} onClick={onDelete}>Delete</button>
      </div>
    </div>
  )
}

function ExportMenu({ title, onClose }: { title: string; onClose: () => void }) {
  const { data } = tl.get()
  const [root, setRoot] = useState(data.mediaRoot)
  const [ph, setPh] = useState(() => localStorage.getItem(PH_KEY) === '1')
  const safe = title.replace(/[^\w-]+/g, '_') || 'draft'
  const plans = (data.mg?.length ?? 0) + (data.sfx?.length ?? 0)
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
      <label className="check" title="MG items also go on V2 (and up) as disabled colour mattes named after the MG text, so the editor sees each slot on the timeline">
        <input type="checkbox" checked={ph} onChange={(e) => { setPh(e.target.checked); localStorage.setItem(PH_KEY, e.target.checked ? '1' : '0') }} />
        <span>Placeholders: MG slots as colour mattes on V2</span>
      </label>
      <button className="primary" disabled={!data.video.length && !data.script.length && !data.refs.length && !plans}
        onClick={() => { tl.update((d) => ({ ...d, mediaRoot: root.trim() })); download(`${safe}.xml`, toFcpXml({ ...tl.get().data, mediaRoot: root.trim() }, title, { placeholders: ph })) }}>
        Premiere Pro XML (clips + script, ref, MG &amp; sound markers)
      </button>
      <button disabled={!plans} onClick={() => download(`${safe}_cue-sheet.csv`, toCueSheet(data), 'text/csv')}>MG + sound cue sheet (.csv)</button>
      <button disabled={!data.script.length} onClick={() => download(`${safe}.srt`, toSrt(data), 'text/plain')}>Script as captions (.srt)</button>
      <p className="muted small">In Premiere: File → Import the .xml. MG and sound plans appear as sequence markers (Window → Markers) named “MG: …” / “SFX: …”. If media shows offline, right-click → Link Media and point at your footage folder.</p>
    </div>
  )
}
