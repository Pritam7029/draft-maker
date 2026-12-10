import { useEffect, useRef, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import { Auth } from './Auth'
import { ScriptEditor } from './ScriptEditor'
import { parseScriptFile } from './lib/parse'
import { cloud, store, supabase } from './lib/store'
import type { Script } from './lib/types'

const requireLogin = import.meta.env.VITE_REQUIRE_LOGIN === 'true'

export default function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [ready, setReady] = useState(!cloud)

  useEffect(() => {
    if (!supabase) return
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); setReady(true) })
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s))
    return () => data.subscription.unsubscribe()
  }, [])

  if (!ready) return null
  // Login is bypassed for now (VITE_REQUIRE_LOGIN=true turns it back on)
  if (cloud && requireLogin && !session) return <Auth />
  return <Workspace session={session} />
}

function Workspace({ session }: { session: Session | null }) {
  const [scripts, setScripts] = useState<Script[]>([])
  const [current, setCurrent] = useState<Script | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    store.listScripts().then((s) => { setScripts(s); setCurrent(s[0] ?? null) }).catch((e) => setErr(e.message))
  }, [])

  const upload = async (file: File) => {
    setBusy(true); setErr('')
    try {
      const html = await parseScriptFile(file)
      const t = new Date().toISOString()
      const s: Script = { id: crypto.randomUUID(), title: file.name.replace(/\.[^.]+$/, ''), html, created_at: t, updated_at: t }
      await store.saveScript(s, file)
      setScripts((xs) => [s, ...xs]); setCurrent(s)
    } catch (e: any) { setErr(e.message ?? String(e)) }
    finally { setBusy(false) }
  }

  const newBlank = async () => {
    const t = new Date().toISOString()
    const s: Script = { id: crypto.randomUUID(), title: 'Untitled script', html: '<p></p>', created_at: t, updated_at: t }
    await store.saveScript(s); setScripts((xs) => [s, ...xs]); setCurrent(s)
  }

  const onSaved = (s: Script) => setScripts((xs) => xs.map((x) => (x.id === s.id ? s : x)))

  const rename = async (title: string) => {
    if (!current) return
    const s = { ...current, title }
    setCurrent(s); onSaved(s); await store.saveScript(s)
  }

  const remove = async () => {
    if (!current || !confirm(`Delete "${current.title}" and its comments?`)) return
    await store.deleteScript(current.id)
    const rest = scripts.filter((x) => x.id !== current.id)
    setScripts(rest); setCurrent(rest[0] ?? null)
  }

  return (
    <div className="app"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) upload(f) }}>
      <header>
        <strong>Draft Maker</strong>
        <select value={current?.id ?? ''} onChange={(e) => setCurrent(scripts.find((s) => s.id === e.target.value) ?? null)}>
          {scripts.length === 0 && <option value="">No scripts yet</option>}
          {scripts.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
        </select>
        <button className="primary" onClick={() => fileInput.current?.click()} disabled={busy}>{busy ? 'Importing…' : '⬆ Upload script'}</button>
        <button onClick={newBlank}>New blank</button>
        {current && <button onClick={remove}>Delete</button>}
        <input ref={fileInput} type="file" hidden accept=".docx,.pdf,.txt"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = '' }} />
        <span className="spacer" />
        {!cloud && <span className="muted">Local mode</span>}
        {supabase && session && <button onClick={() => supabase!.auth.signOut()}>Sign out</button>}
      </header>
      {err && <div className="err bar">{err}</div>}
      <main>
        <section className="left">
          {current ? (
            <>
              <input className="title" value={current.title} onChange={(e) => rename(e.target.value)} />
              <ScriptEditor key={current.id} script={current} onSaved={onSaved} />
            </>
          ) : (
            <div className="empty" onClick={() => fileInput.current?.click()}>
              <p>Drop a script here or click to upload</p>
              <p className="muted">DOCX, PDF or TXT</p>
            </div>
          )}
        </section>
        <section className="right">
          <div className="placeholder">
            <h3>Footage</h3><p className="muted">Google Drive clips will show here (next phase).</p>
          </div>
          <div className="placeholder timeline">
            <h3>Timeline</h3><p className="muted">A-roll timeline (next phase).</p>
          </div>
        </section>
      </main>
    </div>
  )
}
