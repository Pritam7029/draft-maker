import { useEffect, useMemo, useRef, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import type { DockviewApi } from 'dockview-react'
import { Auth } from './Auth'
import { DockLayout, PanelsMenu } from './DockLayout'
import { parseScriptFile } from './lib/parse'
import { cloud, store, supabase } from './lib/store'
import type { Script } from './lib/types'
import { AppContext, type AppState, type ScriptApi } from './state/AppContext'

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
  const [dock, setDock] = useState<DockviewApi | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const scriptApi = useRef<ScriptApi | null>(null)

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

  const onScriptSaved = (s: Script) => setScripts((xs) => xs.map((x) => (x.id === s.id ? s : x)))

  const remove = async () => {
    if (!current || !confirm(`Delete "${current.title}" and its comments?`)) return
    await store.deleteScript(current.id)
    const rest = scripts.filter((x) => x.id !== current.id)
    setScripts(rest); setCurrent(rest[0] ?? null)
  }

  const ctx: AppState = useMemo(() => ({
    current, setCurrent, onScriptSaved, scriptApi,
    openUpload: () => fileInput.current?.click(),
  }), [current])

  return (
    <AppContext.Provider value={ctx}>
      <div className="app"
        onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault() }}
        onDrop={(e) => { const f = e.dataTransfer.files[0]; if (f) { e.preventDefault(); upload(f) } }}>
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
          <PanelsMenu api={dock} />
          {!cloud && <span className="muted">Local mode</span>}
          {supabase && session && <button onClick={() => supabase!.auth.signOut()}>Sign out</button>}
        </header>
        {err && <div className="err bar">{err}</div>}
        <main><DockLayout onApi={setDock} /></main>
      </div>
    </AppContext.Provider>
  )
}
