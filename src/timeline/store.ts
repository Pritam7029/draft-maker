import { useEffect, useSyncExternalStore } from 'react'
import { supabase } from '../lib/store'
import { emptyTimeline, type TimelineData } from './types'

/**
 * One shared timeline per script, used by the Footage, Timeline and Player panels.
 * Saved to Supabase table `timelines` (or localStorage when Supabase isn't configured).
 */
type State = { scriptId: string | null; data: TimelineData; loaded: boolean; playhead: number; playing: boolean }
let state: State = { scriptId: null, data: emptyTimeline(), loaded: false, playhead: 0, playing: false }
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f) } }

const LS = 'draftmaker:timeline:'
let saveTimer: number | undefined

async function load(scriptId: string) {
  state = { ...state, scriptId, data: emptyTimeline(), loaded: false, playhead: 0, playing: false }
  emit()
  let data: TimelineData | null = null
  try {
    if (supabase) {
      const { data: row } = await supabase.from('timelines').select('data').eq('script_id', scriptId).maybeSingle()
      data = (row?.data as TimelineData) ?? null
    } else {
      data = JSON.parse(localStorage.getItem(LS + scriptId) || 'null')
    }
  } catch { /* start empty */ }
  if (state.scriptId !== scriptId) return
  state = { ...state, data: { ...emptyTimeline(), ...(data ?? {}) }, loaded: true }
  emit()
}

function persist() {
  const { scriptId, data } = state
  if (!scriptId) return
  window.clearTimeout(saveTimer)
  saveTimer = window.setTimeout(async () => {
    if (supabase) await supabase.from('timelines').upsert({ script_id: scriptId, data, updated_at: new Date().toISOString() })
    else localStorage.setItem(LS + scriptId, JSON.stringify(data))
  }, 700)
}

export const tl = {
  get: () => state,
  update(fn: (d: TimelineData) => TimelineData) {
    state = { ...state, data: fn(state.data) }
    emit()
    if (state.loaded) persist()
  },
  setPlayhead(t: number) { state = { ...state, playhead: Math.max(0, t) }; emit() },
  setPlaying(p: boolean) { state = { ...state, playing: p }; emit() },
}

/** Subscribe a panel to the timeline of the given script. */
export function useTimeline(scriptId: string | null | undefined) {
  useEffect(() => {
    if (scriptId && scriptId !== state.scriptId) load(scriptId)
  }, [scriptId])
  return useSyncExternalStore(subscribe, () => state)
}
