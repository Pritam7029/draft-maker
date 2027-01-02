import { useEffect, useSyncExternalStore } from 'react'
import { layOut, playOrder, slackOf } from '../timeline/turns'
import { tl } from '../timeline/store'
import type { TimelineData, TLScript } from '../timeline/types'
import { cleanText as clean, layLines, type Line } from './lines'

/**
 * Narration audio for the script track. Audio is looked up by model + voice + text, so a block can be
 * moved, copied or cut freely, and changing its words simply makes it un-narrated again.
 * The ElevenLabs key lives only in the `narrate` edge function; this side sends a passcode.
 */
export const MODELS = [
  { id: 'eleven_v4', label: 'Eleven v4 (best quality)' },
  { id: 'eleven_multilingual_v2', label: 'Multilingual v2' },
  { id: 'eleven_flash_v2_5', label: 'Flash v2.5 (half price, for drafts)' },
]
export interface Voice { id: string; name: string; category?: string; preview: string | null }
export interface Audio { url: string; dur: number }

type State = {
  passcode: string
  voices: Voice[] | null
  audio: Record<string, Audio | null> // null = looked up, none yet
  job: { done: number; total: number } | null
  error: string
}
const URL_ = import.meta.env.VITE_SUPABASE_URL as string | undefined
const PASS = 'draftmaker:narrationPasscode'
export const narrationAvailable = !!URL_

let state: State = { passcode: localStorage.getItem(PASS) ?? '', voices: null, audio: {}, job: null, error: '' }
const subs = new Set<() => void>()
const set = (p: Partial<State>) => { state = { ...state, ...p }; subs.forEach((f) => f()) }
export const narration = { get: () => state }
export const useNarration = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f) } }, () => state)

class ApiError extends Error {
  code: string
  constructor(code: string, message: string) { super(message); this.code = code }
}
async function call<T>(body: object, passcode = state.passcode): Promise<T> {
  let r: Response
  try {
    r = await fetch(`${URL_}/functions/v1/narrate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-narration-passcode': encodeURIComponent(passcode) },
      body: JSON.stringify(body),
    })
  } catch { throw new ApiError('network', 'Could not reach the narration service.') }
  const d = await r.json().catch(() => ({}))
  if (!r.ok) throw new ApiError(d.code ?? 'server', d.error ?? `Narration error ${r.status}`)
  return d as T
}
const fail = (e: unknown) => {
  if (e instanceof ApiError && e.code === 'passcode') { localStorage.removeItem(PASS); set({ passcode: '', voices: null }) }
  set({ error: e instanceof Error ? e.message : String(e) })
}

/* ---------- Which audio belongs to a block ---------- */
const cacheKey = (d: TimelineData, text: string) => `${d.voice!.model}|${d.voice!.id}|${clean(text)}`
export const audioOf = (d: TimelineData, s: TLScript): Audio | null => (d.voice ? state.audio[cacheKey(d, s.text)] ?? null : null)
/** Different lines that have no audio yet. */
export const missingLines = (d: TimelineData, lines: { text: string }[] = d.script) => {
  const all = [...new Set(lines.map((s) => clean(s.text)).filter(Boolean))]
  return d.voice ? all.filter((t) => !state.audio[cacheKey(d, t)]) : all
}

/* ---------- Actions ---------- */
export async function connect(passcode: string) {
  set({ error: '' })
  try {
    const { voices } = await call<{ voices: Voice[] }>({ action: 'voices' }, passcode)
    localStorage.setItem(PASS, passcode)
    set({ passcode, voices })
    if (!tl.get().data.voice && voices[0]) setVoice({ id: voices[0].id, name: voices[0].name, model: MODELS[0].id })
  } catch (e) { fail(e) }
}
export const setVoice = (voice: NonNullable<TimelineData['voice']>) => { set({ error: '' }); tl.update((d) => ({ ...d, voice })) }

/** Find audio made earlier. Free: this never generates anything. */
async function lookup(d: TimelineData, lines: { text: string }[]) {
  if (!state.passcode || !d.voice) return
  const texts = [...new Set(lines.map((s) => clean(s.text)).filter(Boolean))].filter((t) => state.audio[cacheKey(d, t)] === undefined)
  for (let i = 0; i < texts.length; i += 100) {
    const part = texts.slice(i, i + 100)
    const r = await call<{ audio: (Audio | null)[] }>({ action: 'lookup', texts: part, voice: d.voice.id, model: d.voice.model })
    const add = Object.fromEntries(part.map((t, k) => [cacheKey(d, t), r.audio[k]] as const).filter(([k]) => !state.audio[k]))
    set({ audio: { ...state.audio, ...add } })
  }
}

/** Set narrated blocks to their real length. What comes after moves along, so clips and lines still take turns. */
export function fitBlocks(d: TimelineData, texts: Set<string>): TimelineData {
  const cut = new Set(d.script.filter((s) => s.off).map((s) => clean(s.text))) // razor-cut lines keep their lengths
  const script = d.script.map((s) => {
    const a = texts.has(clean(s.text)) && !cut.has(clean(s.text)) ? audioOf(d, s) : null
    return a ? { ...s, dur: a.dur } : s
  })
  return layOut({ ...d, script }, playOrder(d), slackOf(d))
}

/** Put the script's narration lines on the Script track, then generate the missing audio. */
export async function narrateScript(lines: Line[]) {
  if (state.job || tl.get().data.sLocked || tl.get().data.vLocked) return
  tl.update((d) => layLines(d, lines, (t) => (d.voice ? state.audio[cacheKey(d, t)]?.dur : undefined)))
  await narrateAll()
}

let cancelled = false
export const cancelNarration = () => { cancelled = true }
/** Generate audio for every line that has none (this spends ElevenLabs credits). */
export async function narrateAll() {
  const { data: d, scriptId } = tl.get()
  if (!d.voice || state.job) return
  const { id: voice, model } = d.voice
  const queue = missingLines(d), made = new Set<string>()
  if (!queue.length) return
  cancelled = false
  let stop: unknown = null
  set({ error: '', job: { done: 0, total: queue.length } })
  const worker = async () => {
    for (let text = queue.shift(); text && !stop && !cancelled; text = queue.shift()) {
      for (let attempt = 0; ; attempt++) {
        try {
          const a = await call<Audio>({ action: 'speak', text, voice, model })
          made.add(text)
          set({ audio: { ...state.audio, [cacheKey(d, text)]: a }, job: { ...state.job!, done: made.size } })
          break
        } catch (e) {
          if (e instanceof ApiError && e.code === 'busy' && attempt < 4 && !cancelled) { await new Promise((r) => setTimeout(r, 1500 * 2 ** attempt)); continue }
          stop = e
          break
        }
      }
    }
  }
  await Promise.all([worker(), worker()]) // the free plan allows 2 at a time
  set({ job: null })
  if (stop) fail(stop)
  // The person may have moved on to another project or voice while this ran
  const now = tl.get()
  if (made.size && now.scriptId === scriptId && now.data.voice?.id === voice && now.data.voice.model === model && !now.data.sLocked && !now.data.vLocked) tl.update((x) => fitBlocks(x, made))
}

/** Keep the audio map filled in for the open timeline. */
export function useNarrationLookup(d: TimelineData, extra: Line[] = []) {
  const { passcode } = useNarration()
  const lines = [...d.script, ...extra].map((s) => clean(s.text)).join('\n')
  useEffect(() => {
    if (!passcode || !d.voice || !lines) return
    const t = setTimeout(() => { const now = tl.get().data; lookup(now, [...now.script, ...extra]).catch(fail) }, 600)
    return () => clearTimeout(t)
  }, [passcode, d.voice?.id, d.voice?.model, lines])
}
