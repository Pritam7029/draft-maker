import { useEffect, useRef, useState } from 'react'
import type { TimelineData } from '../timeline/types'
import { MODELS, cancelNarration, connect, missingLines, narrateAll, narrationAvailable, setVoice, useNarration } from './store'

/** Timeline toolbar: pick a voice and generate narration for the script track. */
export function NarrationMenu({ data }: { data: TimelineData }) {
  const n = useNarration()
  const [open, setOpen] = useState(false)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const sample = useRef<HTMLAudioElement | null>(null)

  const join = async (p: string) => { setBusy(true); await connect(p); setBusy(false) }
  useEffect(() => { if (open && n.passcode && !n.voices && !busy && !n.error) join(n.passcode) }, [open, n.passcode, n.voices])
  useEffect(() => { if (!open) sample.current?.pause() }, [open])
  if (!narrationAvailable) return null

  const missing = missingLines(data)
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
                : <button className="primary" disabled={!missing.length || !data.voice} onClick={narrateAll}>
                    {!data.script.length ? 'No lines on the script track' : missing.length ? `Narrate ${missing.length} ${missing.length === 1 ? 'line' : 'lines'} (${chars.toLocaleString()} characters)` : 'All lines are narrated'}
                  </button>}
              <p className="muted small">Only new or changed lines use ElevenLabs credits. Blocks are resized to match the voice.</p>
            </>
          )}
          {n.error && <p className="err small" role="alert">{n.error}</p>}
        </div>
      )}
    </div>
  )
}
