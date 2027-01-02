import { useEffect, useRef, useState } from 'react'
import { useApp } from '../state/AppContext'
import { tl, useTimeline } from '../timeline/store'
import { StillImage } from '../timeline/StillImage'
import { clipUrl, ensureServiceWorker, originalUrl } from '../timeline/drive'
import { driveError, ensureProxies, unplayable, proxyKey, requestProxy, useProxies } from '../timeline/proxy'
import { useUploads } from '../timeline/uploads'
import { Spinner, useVideoLoading } from '../timeline/Loading'
import { voiceAt } from '../narration/playback'
import { useNarration } from '../narration/store'
import { clipEnd, fmtTime, isStill, totalDuration, type TimelineData, type TLClip } from '../timeline/types'

let mounted = 0
export const isPlayerMounted = () => mounted > 0

/** Clip under the playhead. Clip edges aren't always on a whole frame, so a playhead parked on the nearest frame
 *  counts as inside a clip that starts up to half a frame later. */
const activeAt = (video: TLClip[], t: number, fps = 30) => {
  const e = 0.5 / (fps || 30)
  return video.find((c) => t >= c.start - e && t < clipEnd(c) - e)
}

const stillAt = (d: TimelineData, a: TLClip | undefined) => !!a && isStill(d.clips.find((c) => c.id === a.clipId))

/** Program monitor: plays the timeline (A-roll clips back to back, script passage as a caption). */
export function PlayerPanel() {
  const { current } = useApp()
  const { data, playhead, playing, rate } = useTimeline(current?.id)
  const fwd = playing && rate > 0
  useNarration()
  const voiced = voiceAt(data, playhead)
  const v = useRef<HTMLVideoElement>(null)
  const loadedSrc = useRef<string | null>(null)
  const [, rerender] = useState(0)
  const [showText, setShowText] = useState(true)
  const [playErr, setPlayErr] = useState('')

  useEffect(() => { mounted++; ensureProxies(); ensureServiceWorker().then(() => rerender((n) => n + 1)); return () => { mounted-- } }, [])

  useUploads(data.clips)
  const byId = new Map(data.clips.map((c) => [c.id, c]))
  const act = activeAt(data.video, playhead, data.fps)
  const px = useProxies()
  const still = act && isStill(byId.get(act.clipId)) ? byId.get(act.clipId)! : null
  const src = act && !still ? clipUrl(byId.get(act.clipId)) : null
  const loading = useVideoLoading(v, src)
  // Clips on the timeline get their 360p copy first, in timeline order
  const order = [...data.video].sort((a, b) => a.start - b.start).map((c) => c.clipId).join(',')
  useEffect(() => {
    for (const id of new Set(order.split(',').filter(Boolean))) { const c = byId.get(id); if (c) requestProxy(c, () => originalUrl(c)) }
  }, [order])
  // Preload the next clip (only when it's a fast local/360p file, so it doesn't steal bandwidth)
  const next = act ? [...data.video].sort((a, b) => a.start - b.start).find((c) => c.start >= clipEnd(act) - 1e-3) : undefined
  const nextClip = next ? byId.get(next.clipId) : undefined
  const nextStill = isStill(nextClip) ? clipUrl(nextClip) : null
  const nextSrc = nextClip && !nextStill && (nextClip.origin !== 'drive' || (px.useProxies && px.byKey[proxyKey(nextClip) ?? '']?.status === 'done')) ? clipUrl(nextClip) : null
  const actClip = act ? byId.get(act.clipId) : undefined
  const actState = actClip && proxyKey(actClip) ? px.byKey[proxyKey(actClip)!] : undefined
  const line = data.script.find((s) => playhead >= s.start && playhead < s.start + s.dur)
  const refNow = (data.refs ?? []).find((s) => playhead >= s.start && playhead < s.start + s.dur)

  // Point the <video> at the active clip and the right frame
  useEffect(() => {
    const el = v.current
    if (!el) return
    el.muted = !!data.vMuted
    el.volume = voiced ? 0.15 : 1 // footage sound drops under the narration
    if (!act || !src) { if (!el.paused) el.pause(); return }
    const want = Math.max(act.in, act.in + (playhead - act.start))
    if (loadedSrc.current !== src) {
      loadedSrc.current = src
      el.src = src
      el.currentTime = want
    } else if (!fwd && Math.abs(el.currentTime - want) > 0.04 && !(playing && el.seeking)) el.currentTime = want
    else if (fwd && !el.seeking && !el.error) {
      // Resync while playing. If the clip is still loading, aim a little ahead so it can catch the moving playhead.
      const drift = Math.abs(el.currentTime - want)
      if (el.readyState >= 2 ? drift > 0.35 : drift > 3) el.currentTime = el.readyState >= 2 ? want : want + 1.5
    }
    if (fwd) el.playbackRate = rate
    if (fwd && el.paused) el.play().catch(() => {})
    if (!fwd && !el.paused) el.pause()
  }, [act?.id, src, playhead, playing, rate, data.vMuted, voiced])

  // Clock: follow the video while a clip plays, wall clock across gaps
  useEffect(() => {
    if (!playing) return
    let last = performance.now(), raf = 0, stalled = 0
    const tick = (now: number) => {
      const dt = (now - last) / 1000; last = now
      const st = tl.get(), el = v.current
      const a = activeAt(st.data.video, st.playhead, st.data.fps)
      let t: number
      if (st.rate < 0) {
        t = st.playhead + dt * st.rate // reverse shuttle: wall clock, video seeks
        if (t <= 0) { tl.setPlayhead(0); tl.setPlaying(false); return }
        tl.setPlayhead(t); raf = requestAnimationFrame(tick); return
      }
      const videoLive = !!(a && el && loadedSrc.current && !el.error && !el.seeking && el.readyState >= 2 && !el.paused)
      if (videoLive) stalled = 0; else stalled += dt
      if (stillAt(st.data, a)) t = st.playhead + dt * st.rate // a still image has no clock of its own
      else if (videoLive) t = a!.start + (el!.currentTime - a!.in)
      // A clip that can't play, or is still loading, never holds the playhead: after a short grace the wall clock
      // keeps time so the rest of the timeline (narration, captions, the next clips) comes in on time.
      else if (a && el && loadedSrc.current && !el.error && stalled < 0.5) t = st.playhead
      else t = st.playhead + dt * st.rate
      if (a && t >= clipEnd(a) - 0.02) t = clipEnd(a)
      if (t >= totalDuration(st.data)) { tl.setPlayhead(totalDuration(st.data)); tl.setPlaying(false); return }
      tl.setPlayhead(t)
      raf = requestAnimationFrame(tick)
    }
    if (rate > 0 && tl.get().playhead >= totalDuration(tl.get().data) - 0.01) tl.setPlayhead(0)
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, rate])

  if (!current) return <div className="panel-body pad"><p className="muted">Open or upload a script first.</p></div>
  const total = totalDuration(data)

  return (
    <div className="panel-body col player">
      <div className="pl-screen" onClick={() => tl.setPlaying(!playing)}>
        <video ref={v} playsInline preload="auto" style={{ visibility: act && src ? 'visible' : 'hidden' }}
          onError={async () => { const m = src && await driveError(src); setPlayErr(m || (unplayable(actClip) ? `${actClip!.name}: browsers can't play this format (VOB/MPEG-2). Convert it to MP4 to see it here.` : 'This clip could not be played.') + ' The timeline keeps playing.') }} onLoadedData={() => setPlayErr('')} />
        {still && <StillImage key={still.id} clip={still} />}
        {nextStill && <img key={nextStill} src={nextStill} alt="" className="preload" />}
        {playErr && act && src && <div className="pl-gap err small pl-err">{playErr}</div>}
        {nextSrc && nextSrc !== src && <video key={nextSrc} src={nextSrc} preload="auto" muted className="preload" onLoadedData={(e) => { if (next) e.currentTarget.currentTime = next.in }} />}
        {act && src && loading && !playErr && <Spinner label={actState?.status === 'done' && px.useProxies ? 'Loading…' : actState?.status === 'working' ? `Loading original · 360p copy ${Math.round(actState.progress * 100)}%` : 'Loading original from Drive…'} />}
        {!act && <div className="pl-gap muted">{data.video.length ? '' : 'Timeline preview'}</div>}
        {act && !src && !still && <div className="pl-gap muted">Clip not playable here (add API key / relink)</div>}
        {showText && line && <div className="pl-caption">{line.text}</div>}
        {refNow && <div className="pl-ref" title={refNow.title}>{refNow.tags.length ? refNow.tags.map((t) => '#' + t).join(' ') : refNow.title}</div>}
      </div>
      <div className="pl-bar">
        <button className="primary" onClick={() => tl.setPlaying(!playing)}>{playing ? '⏸' : '▶'}</button>
        <input type="range" min={0} max={Math.max(total, 0.1)} step={0.01} value={Math.min(playhead, total)} onChange={(e) => tl.setPlayhead(Number(e.target.value))} />
        <span className="small">{fmtTime(playhead)} / {fmtTime(total)}</span>
        <button className={showText ? 'on' : ''} title="Show script as caption" onClick={() => setShowText(!showText)}>Aa</button>
      </div>
    </div>
  )
}
