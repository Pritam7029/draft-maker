import { useEffect, useSyncExternalStore } from 'react'
import { supabase } from '../lib/store'
import { emptyTimeline, type TimelineData } from './types'

/**
 * One shared timeline per script, used by the Footage, Timeline and Player panels.
 * Saved to Supabase table `timelines` (or localStorage when Supabase isn't configured).
 */
type State = {
  scriptId: string | null; data: TimelineData; loaded: boolean; playhead: number; playing: boolean
  rate: number // playback speed; negative = reverse (J)
  canUndo: boolean; canRedo: boolean
}
let state: State = { scriptId: null, data: emptyTimeline(), loaded: false, playhead: 0, playing: false, rate: 1, canUndo: false, canRedo: false }

/* Undo history: snapshots of the two tracks (footage bin changes aren't undoable). */
type Snap = Pick<TimelineData, 'video' | 'script' | 'refs'>
let undoStack: Snap[] = [], redoStack: Snap[] = []
let gesture = false
const snapOf = (d: TimelineData): Snap => ({ video: d.video, script: d.script, refs: d.refs })
const syncFlags = () => { state = { ...state, canUndo: undoStack.length > 0, canRedo: redoStack.length > 0 } }
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f) } }

const LS = 'draftmaker:timeline:'
let saveTimer: number | undefined
let unsaved: (() => Promise<void>) | null = null // the edit waiting for saveTimer
let saving: Promise<void> = Promise.resolve()   // writes run one after another

async function load(scriptId: string) {
  undoStack = []; redoStack = []
  state = { ...state, scriptId, data: emptyTimeline(), loaded: false, playhead: 0, playing: false, rate: 1, canUndo: false, canRedo: false }
  emit()
  let data: TimelineData | null = null
  try {
    await flush().catch(() => {}) // the script we came from may still have an edit waiting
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
  unsaved = async () => {
    if (supabase) {
      const { error } = await supabase.from('timelines').upsert({ script_id: scriptId, data, updated_at: new Date().toISOString() })
      if (error) throw error
    } else localStorage.setItem(LS + scriptId, JSON.stringify(data))
  }
  saveTimer = window.setTimeout(() => { flush().catch(() => {}) }, 700)
}

/** Save a waiting edit now, and wait for writes already on their way. Throws if the save fails. */
function flush(): Promise<void> {
  window.clearTimeout(saveTimer)
  const write = unsaved
  unsaved = null
  if (write) saving = saving.catch(() => {}).then(write).catch((e) => { unsaved ??= write; throw e })
  return saving
}

export const tl = {
  get: () => state,
  flush,
  subscribe,
  /** True while an item is being dragged on the timeline. */
  inGesture: () => gesture,
  /** Change the timeline. Edits to the tracks are undoable automatically. */
  update(fn: (d: TimelineData) => TimelineData) {
    const prev = state.data, next = fn(prev)
    if (next === prev) return
    if (!gesture && (next.video !== prev.video || next.script !== prev.script || next.refs !== prev.refs)) {
      undoStack = [...undoStack.slice(-199), snapOf(prev)]; redoStack = []
    }
    state = { ...state, data: next }
    syncFlags(); emit()
    if (state.loaded) persist()
  },
  /** Forget undo steps, after a change that must be undone in the script instead. */
  clearUndo() { undoStack = []; redoStack = []; syncFlags(); emit() },
  /** Group a drag (many updates) into one undo step. */
  beginGesture() { if (gesture) return; undoStack = [...undoStack.slice(-199), snapOf(state.data)]; redoStack = []; gesture = true; syncFlags(); emit() },
  endGesture() {
    gesture = false
    const top = undoStack[undoStack.length - 1]
    if (top && JSON.stringify(top) === JSON.stringify(snapOf(state.data))) { undoStack.pop(); syncFlags() }
    emit()
  },
  undo() {
    const s = undoStack.pop(); if (!s) return
    redoStack.push(snapOf(state.data)); state = { ...state, data: { ...state.data, ...s } }; syncFlags(); emit(); persist()
  },
  redo() {
    const s = redoStack.pop(); if (!s) return
    undoStack.push(snapOf(state.data)); state = { ...state, data: { ...state.data, ...s } }; syncFlags(); emit(); persist()
  },
  // A parked playhead always sits exactly on a frame, so the ruler, clip edges and the player agree
  setPlayhead(t: number) { state = { ...state, playhead: state.playing ? Math.max(0, t) : onFrame(t, state.data.fps) }; emit() },
  setPlaying(p: boolean, rate = 1) {
    state = { ...state, playing: p, rate: p ? rate : 1, playhead: p ? state.playhead : onFrame(state.playhead, state.data.fps) }; emit()
  },
}

const onFrame = (t: number, fps?: number) => { const f = fps && fps > 0 ? fps : 30; return Math.max(0, Math.round(t * f) / f) }

/** Subscribe a panel to the timeline of the given script. */
export function useTimeline(scriptId: string | null | undefined) {
  useEffect(() => {
    if (scriptId && scriptId !== state.scriptId) load(scriptId)
  }, [scriptId])
  return useSyncExternalStore(subscribe, () => state)
}

/** The timeline's contents only, so playback doesn't re-render the caller. */
export const useTimelineData = () => useSyncExternalStore(subscribe, () => state.data)
