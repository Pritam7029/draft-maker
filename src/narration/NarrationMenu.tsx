import { useEffect, useMemo, useRef, useState } from 'react'
import type { TimelineData } from '../timeline/types'
import { narrationLines, strays, trackMatches } from './lines'
import { MODELS, cancelNarration, connect, missingLines, narrateScript, narrationAvailable, setVoice, useNarration, useNarrationLookup } from './store'

/** Timeline toolbar: pick a voice and narrate the script. */
export function NarrationMenu({ data, getHtml }: { data: TimelineData; getHtml: () => string }) {
  const n = useNarration()
  const [open, setOpen] = useState(false)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const sample = useRef<HTMLAudioElement | null>(null)

  const join = async (p: string) => { setBusy(true); await connect(p); setBusy(false) }
  useEffect(() => { if (open && n.passcode && !n.voices && !busy && !n.error) join(n.passcode) }, [open, n.passcode, n.voices])
  useEffect(() => { if (!open) sample.current?.pause() }, [open])
  // Follow typing in the script while the menu is open
  const [html, setHtml] = useState('')
  useEffect(() => {
    if (!open) return
    setHtml(getHtml())
    const t = setInterval(() => setHtml(getHtml()), 1000)
    return () => clearInterval(t)
  }, [open])
  const lines = useMemo(() => narrationLines(html), [html])
  useNarrationLookup(data, lines)
  if (!narrationAvailable) return null

  const missing = missingLines(data, lines)
  const inStep = trackMatches(data, lines), extra = strays(data, lines)
  const chars = missing.reduce((a, t) => a + t.length, 0)
  const voice = n.voices?.find((v) => v.id === data.voice?.id)
  const model = data.voice?.model ?? MODELS[0].id
  const play = () => {
    sample.current?.pause()
    if (voice?.preview) { sample.current = new Audio(voice.preview); sample.current.play().catch(() => {}) }
  }

  return (
    <div className="menu">
      <button onClick={() => setOpen(!open)} title="Turn script lines into speech">{n.job ? `Narrating ${n.job.done}/${n.job.total}` : 'Narration'}</button>
      {open && (
        <div className="menu-pop tl-export narr" onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false) }}>
          {!n.voices ? (
            <form onSubmit={(e) => { e.preventDefault(); if (code.trim()) join(code.trim()) }}>
              <label>Narration passcode
                <input type="password" autoFocus autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />
              </label>
              <button className="primary" disabled={busy || !code.trim()}>{busy ? 'Checking…' : 'Unlock'}</button>
            </form>
          ) : (
            <>
              <label>Voice
                <span className="row">
                  <select value={data.voice?.id ?? ''} disabled={!!n.job} onChange={(e) => { const v = n.voices!.find((x) => x.id === e.target.value)!; setVoice({ id: v.id, name: v.name, model }) }}>
                    {!voice && <option value={data.voice?.id ?? ''}>{data.voice?.name ?? 'Pick a voice'}</option>}
                    {n.voices.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
                  </select>
                  <button type="button" disabled={!voice?.preview} onClick={play} title="Hear a sample of this voice">Sample</button>
                </span>
              </label>
              <label>Model
                <select value={model} disabled={!!n.job || !data.voice} onChange={(e) => setVoice({ ...data.voice!, model: e.target.value })}>
                  {MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
              </label>
              {n.job
                ? <button onClick={cancelNarration}>Stop ({n.job.done} of {n.job.total} done)</button>
                : <button className="primary" disabled={!data.voice || data.sLocked || data.vLocked || !lines.length || (!missing.length && inStep)} onClick={() => narrateScript(lines)}>
                    {!lines.length ? 'The script has no lines yet' : missing.length ? `Narrate ${missing.length} ${missing.length === 1 ? 'line' : 'lines'} (${chars.toLocaleString()} characters)` : inStep ? 'All lines are narrated' : 'Update the timeline from the script'}
                  </button>}
              {(data.sLocked || data.vLocked) && <p className="muted small">Unlock the A-roll and Script tracks to narrate. Clips move to make room for the voice.</p>}
              {extra > 0 && !data.sLocked && <p className="muted small">Replaces {extra} {extra === 1 ? 'block' : 'blocks'} on the Script track that {extra === 1 ? "isn't a line" : "aren't lines"} in the script. You can undo it.</p>}
              <p className="muted small">Only new or changed lines use ElevenLabs credits. Blocks are resized to match the voice.</p>
            </>
          )}
          {n.error && <p className="err small" role="alert">{n.error}</p>}
        </div>
      )}
    </div>
  )
}
