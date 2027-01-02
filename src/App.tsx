import { useEffect, useMemo, useRef, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import type { DockviewApi } from 'dockview-react'
import { Auth } from './Auth'
import { Backups } from './Backups'
import { DockLayout, PanelsMenu } from './DockLayout'
import { Home } from './Home'
import { isBackupsHash, isVersionHash, openBackups, openProject, projectFromHash, versionHash } from './lib/route'
import { cloud, rootId, store, supabase } from './lib/store'
import type { Script } from './lib/types'
import { tl } from './timeline/store'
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
  const [versions, setVersions] = useState<Script[]>([])
  const [switching, setSwitching] = useState(false)
  const [err, setErr] = useState('')
  const [dock, setDock] = useState<DockviewApi | null>(null)
  const scriptApi = useRef<ScriptApi | null>(null)

  useEffect(() => {
    const load = async () => {
      const p = await store.getScript(projectId)
      if (!p) return openProject(null)
      const vs = await store.listVersions(rootId(p))
      setVersions(vs)
      setCurrent(isVersionHash() ? p : vs[vs.length - 1])
    }
    load().catch((e) => setErr(e.message))
  }, [projectId])

  const renaming = useRef<Promise<void>>(Promise.resolve()) // so a reload of the tabs never shows the old name

  /** Save pending script and timeline edits of the open version, then open another one. */
  const switchTo = async (target: () => Promise<Script | null>) => {
    setErr('')
    setSwitching(true) // no typing while the version changes
    try {
      if (scriptApi.current && !(await scriptApi.current.flush())) throw new Error('Your latest script changes are not saved yet. Sort that out first, then try again.')
      await tl.flush()
      await renaming.current
      const s = await target()
      if (!s) throw new Error('That version no longer exists.')
      setCurrent(s)
      history.replaceState(null, '', versionHash(s.id)) // so a reload stays on this version
      setVersions(await store.listVersions(rootId(s)))
    } catch (e: any) { setErr(e.message ?? String(e)) }
    finally { setSwitching(false) }
  }

  const renameVersion = async (id: string, name: string) => {
    const version_name = name.trim() || null
    const show = (v: string | null | undefined) => {
      setVersions((vs) => vs.map((x) => (x.id === id ? { ...x, version_name: v } : x)))
      setCurrent((c) => (c?.id === id ? { ...c, version_name: v } : c))
    }
    const before = versions.find((v) => v.id === id)?.version_name
    setErr('')
    show(version_name)
    renaming.current = store.renameVersion(id, version_name).catch((e: any) => { show(before); setErr(e.message ?? String(e)) })
    await renaming.current
  }

  const onScriptSaved = (s: Script) => setCurrent((c) => (c && c.id === s.id ? { ...c, ...s } : c))

  const toggleDone = async () => {
    if (!current) return
    const s: Script = { ...current, status: current.status === 'done' ? 'in_progress' : 'done' }
    setCurrent(s)
    try { await store.patchScript(rootId(s), { status: s.status }) } catch (e: any) { setErr(e.message ?? String(e)) }
  }

  const ctx: AppState = useMemo(() => ({
    current, setCurrent, versions, onScriptSaved, scriptApi,
    openVersion: (id) => switchTo(() => store.getScript(id)),
    saveAsVersion: async () => { if (current) await switchTo(() => store.saveAsVersion(current.id)) },
    newBlankVersion: async () => { if (current) await switchTo(() => store.newBlankVersion(current.id)) },
    renameVersion,
    openUpload: () => openProject(null),
  }), [current, versions])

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
          {cloud && <button onClick={() => openBackups(current?.id ?? projectId)} title="Version history and backups">History</button>}
          {!cloud && <span className="muted">Local mode</span>}
          {signOut && <button onClick={signOut}>Sign out</button>}
        </header>
        {err && <div className="err bar">{err}</div>}
        <main inert={switching}>{current && <DockLayout onApi={setDock} />}</main>
        <NarrationPlayback />
      </div>
    </AppContext.Provider>
  )
}
