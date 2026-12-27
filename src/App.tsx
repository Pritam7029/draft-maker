import { useEffect, useMemo, useRef, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import type { DockviewApi } from 'dockview-react'
import { Auth } from './Auth'
import { Backups } from './Backups'
import { DockLayout, PanelsMenu } from './DockLayout'
import { Home } from './Home'
import { isBackupsHash, openBackups, openProject, projectFromHash } from './lib/route'
import { cloud, store, supabase } from './lib/store'
import type { Script } from './lib/types'
import { useNarrationPlayback } from './narration/playback'
import { AppContext, type AppState, type ScriptApi } from './state/AppContext'

const requireLogin = import.meta.env.VITE_REQUIRE_LOGIN === 'true'


export default function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [ready, setReady] = useState(!cloud)
  const [projectId, setProjectId] = useState(projectFromHash)
  const [onBackups, setOnBackups] = useState(isBackupsHash)

  useEffect(() => {
    const on = () => { setProjectId(projectFromHash()); setOnBackups(isBackupsHash()) }
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])

  useEffect(() => {
    if (!supabase) return
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); setReady(true) })
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s))
    return () => data.subscription.unsubscribe()
  }, [])

  if (!ready) return null
  // Login is bypassed for now (VITE_REQUIRE_LOGIN=true turns it back on)
  if (cloud && requireLogin && !session) return <Auth />
  const signOut = supabase && session ? () => supabase!.auth.signOut() : undefined
  if (onBackups) return <Backups key={location.hash} />
  return projectId ? <Workspace key={projectId} projectId={projectId} signOut={signOut} /> : <Home signOut={signOut} />
}

/** Headless: keeps narration in step with the timeline. */
function NarrationPlayback() { useNarrationPlayback(); return null }

function Workspace({ projectId, signOut }: { projectId: string; signOut?: () => void }) {
  const [current, setCurrent] = useState<Script | null>(null)
  const [err, setErr] = useState('')
  const [dock, setDock] = useState<DockviewApi | null>(null)
  const scriptApi = useRef<ScriptApi | null>(null)

  useEffect(() => {
    store.listScripts().then((s) => {
      const p = s.find((x) => x.id === projectId)
      if (p) setCurrent(p); else openProject(null)
    }).catch((e) => setErr(e.message))
  }, [projectId])

  const onScriptSaved = (s: Script) => setCurrent((c) => (c && c.id === s.id ? { ...c, ...s } : c))

  const toggleDone = async () => {
    if (!current) return
    const s: Script = { ...current, status: current.status === 'done' ? 'in_progress' : 'done' }
    setCurrent(s)
    try { await store.patchScript(s.id, { status: s.status }) } catch (e: any) { setErr(e.message ?? String(e)) }
  }

  const ctx: AppState = useMemo(() => ({
    current, setCurrent, onScriptSaved, scriptApi,
    openUpload: () => openProject(null),
  }), [current])

  const done = current?.status === 'done'
  return (
    <AppContext.Provider value={ctx}>
      <div className="app">
        <header>
          <button onClick={() => openProject(null)} title="Back to all projects">← Projects</button>
          <strong className="proj-name">{current?.title ?? 'Loading…'}</strong>
          {current && <span className={'badge' + (done ? ' done' : '')}>{done ? 'Done' : 'In progress'}</span>}
          {current && <button onClick={toggleDone}>{done ? 'Reopen' : 'Mark done'}</button>}
          <span className="spacer" />
          <PanelsMenu api={dock} />
          {cloud && <button onClick={() => openBackups(projectId)} title="Version history and backups">History</button>}
          {!cloud && <span className="muted">Local mode</span>}
          {signOut && <button onClick={signOut}>Sign out</button>}
        </header>
        {err && <div className="err bar">{err}</div>}
        <main>{current && <DockLayout onApi={setDock} />}</main>
        <NarrationPlayback />
      </div>
    </AppContext.Provider>
  )
}
