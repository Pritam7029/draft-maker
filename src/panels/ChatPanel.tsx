import { useEffect, useRef, useState } from 'react'
import { useApp } from '../state/AppContext'

type Msg = { role: 'user' | 'assistant'; content: string; pinned?: number }

const LS_STYLE = 'draftmaker:ai-style'
const LS_REFS = 'draftmaker:ai-refs'
const chatKey = (id?: string) => `draftmaker:chat:${id ?? 'none'}`

const QUICK = [
  'Review this script and pin comments where it can improve.',
  'How strong is the hook? Comment on the first lines.',
  'Suggest visuals / footage for each section as comments.',
]

/** Side chat backed by Claude (via /api/chat). Reads the open script and pins comments into it. */
export function ChatPanel() {
  const { current: script, scriptApi } = useApp()
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [showSetup, setShowSetup] = useState(false)
  const [style, setStyle] = useState(() => localStorage.getItem(LS_STYLE) ?? '')
  const [refs, setRefs] = useState(() => localStorage.getItem(LS_REFS) ?? '')
  const end = useRef<HTMLDivElement>(null)

  useEffect(() => { setMsgs(JSON.parse(localStorage.getItem(chatKey(script?.id)) || '[]')) }, [script?.id])
  useEffect(() => { if (!busy) localStorage.setItem(chatKey(script?.id), JSON.stringify(msgs.slice(-40))) }, [msgs, busy, script?.id])
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }) }, [msgs])
  useEffect(() => { localStorage.setItem(LS_STYLE, style) }, [style])
  useEffect(() => { localStorage.setItem(LS_REFS, refs) }, [refs])

  const send = async (text: string) => {
    if (!text.trim() || busy) return
    setErr(''); setInput(''); setBusy(true)
    const history: Msg[] = [...msgs, { role: 'user', content: text.trim() }]
    setMsgs([...history, { role: 'assistant', content: '', pinned: 0 }])
    const patch = (f: (m: Msg) => Msg) => setMsgs((ms) => [...ms.slice(0, -1), f(ms[ms.length - 1])])
    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          messages: history.map(({ role, content }) => ({ role, content })),
          script: script ? { title: script.title, text: scriptApi.current?.getText() ?? '' } : undefined,
          style,
          references: refs.split(/\n-{3,}\n/).map((r) => r.trim()).filter(Boolean),
        }),
      })
      if (!res.ok || !res.body) {
        const j = await res.json().catch(() => null)
        throw new Error(j?.error ?? `Chat failed (${res.status})`)
      }
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
      let buf = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buf += value
        const lines = buf.split('\n'); buf = lines.pop() ?? ''
        for (const line of lines) {
          if (!line.trim()) continue
          const ev = JSON.parse(line)
          if (ev.t === 'text') patch((m) => ({ ...m, content: m.content + ev.v }))
          else if (ev.t === 'comment' && (await scriptApi.current?.addComment(ev.quote, ev.body, 'AI')))
            patch((m) => ({ ...m, pinned: (m.pinned ?? 0) + 1 }))
          else if (ev.t === 'error') setErr(ev.v)
        }
      }
    } catch (e: any) {
      setErr(e.message ?? String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="panel-body chat">
      <div className="chat-head">
        <strong>✦ AI assistant</strong>
        <span className="spacer" />
        <button onClick={() => setShowSetup((v) => !v)} className={showSetup ? 'on' : ''}>Train</button>
        <button onClick={() => setMsgs([])} disabled={busy || !msgs.length}>Clear</button>
      </div>
      {showSetup && (
        <div className="chat-setup">
          <label>Channel style / rules
            <textarea rows={4} value={style} onChange={(e) => setStyle(e.target.value)}
              placeholder="Tone, pacing, hook style, words to avoid, how you like visuals described…" />
          </label>
          <label>Reference scripts (separate with a line of ---)
            <textarea rows={5} value={refs} onChange={(e) => setRefs(e.target.value)}
              placeholder="Paste scripts from videos you like. The AI uses them as examples." />
          </label>
        </div>
      )}
      <div className="chat-log">
        {msgs.length === 0 && (
          <div className="chat-quick">
            {!script && <p className="muted">Open a script to get started.</p>}
            {QUICK.map((q) => <button key={q} disabled={!script || busy} onClick={() => send(q)}>{q}</button>)}
          </div>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={`msg ${m.role}`}>
            <p>{m.content || (busy && i === msgs.length - 1 ? '…' : '')}</p>
            {!!m.pinned && <span className="pinned">📌 {m.pinned} comment{m.pinned > 1 ? 's' : ''} added to script</span>}
          </div>
        ))}
        <div ref={end} />
      </div>
      {err && <div className="err chat-err">{err}</div>}
      <form className="chat-input" onSubmit={(e) => { e.preventDefault(); send(input) }}>
        <textarea rows={2} value={input} placeholder="Ask about the script…" onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(input) } }} />
        <button className="primary" disabled={busy || !input.trim()}>{busy ? '…' : 'Send'}</button>
      </form>
    </div>
  )
}
