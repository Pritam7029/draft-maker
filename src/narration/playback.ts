import { useEffect } from 'react'
import { useApp } from '../state/AppContext'
import { tl, useTimeline } from '../timeline/store'
import type { TimelineData, TLScript } from '../timeline/types'
import { audioOf, useNarrationLookup } from './store'

const at = (d: TimelineData, t: number) => d.script.find((s) => t >= s.start - 1e-4 && t < s.start + s.dur - 1e-4)

/** Is a narrated line playing at time t? The player turns the footage down under it. */
export function voiceAt(d: TimelineData, t: number) {
  if (d.sMuted) return false
  const s = at(d, t), a = s && audioOf(d, s)
  return !!s && !!a && t - s.start + (s.off ?? 0) < a.dur
}

/** Plays narration in step with the playhead, whichever panel is driving it. */
export function useNarrationPlayback() {
  const { current } = useApp()
  const { data, playing, rate } = useTimeline(current?.id)
  useNarrationLookup(data)

  useEffect(() => {
    if (!playing || rate <= 0) return
    const els = new Map<string, HTMLAudioElement>()
    const elFor = (d: TimelineData, s: TLScript) => {
      const a = audioOf(d, s)
      if (!a) return null
      let el = els.get(s.id)
      if (!el || el.src !== a.url) { el?.pause(); el = new Audio(a.url); el.preload = 'auto'; els.set(s.id, el) }
      return el
    }
    let raf = 0, last = -1, moved = performance.now()
    const tick = (now: number) => {
      const { data: d, playhead: t } = tl.get()
      if (t !== last) { last = t; moved = now }
      // While footage loads the playhead waits, so the voice waits too
      const s = !d.sMuted && now - moved < 150 ? at(d, t) : undefined
      const el = s ? elFor(d, s) : null
      for (const e of els.values()) if (e !== el && !e.paused) e.pause()
      if (s && el) {
        const want = t - s.start + (s.off ?? 0)
        if (want >= audioOf(d, s)!.dur) el.pause()
        else {
          el.playbackRate = Math.min(rate, 4)
          if (!el.seeking && Math.abs(el.currentTime - want) > 0.3) el.currentTime = want
          if (el.paused && !el.ended) el.play().catch(() => {})
        }
      }
      // Load the lines coming up, and let go of the ones far away
      for (const x of d.script) {
        if (x.start > t && x.start < t + 15) elFor(d, x)
        else if (els.has(x.id) && x !== s && Math.abs(x.start - t) > 90) { els.get(x.id)!.pause(); els.delete(x.id) }
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => { cancelAnimationFrame(raf); els.forEach((e) => e.pause()) }
  }, [playing, rate])
}
