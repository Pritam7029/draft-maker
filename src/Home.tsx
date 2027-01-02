import { useEffect, useRef, useState } from 'react'
import { openBackups, openProject } from './lib/route'
import { parseScriptFile } from './lib/parse'
import { cloud, rootId, store, versionNo } from './lib/store'
import type { Member, Script } from './lib/types'
import { Avatar, TeamPanel } from './Team'

const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  return d < 30 ? `${d} d ago` : new Date(iso).toLocaleDateString()
}
const snippet = (html: string) => new DOMParser().parseFromString(html, 'text/html').body.textContent?.trim().slice(0, 140) ?? ''

/** One card per project: text of its newest version that has any, time of its latest edit. */
const toProjects = (all: Script[]) => all.filter((s) => !s.parent_id).map((p) => {
  const vs = all.filter((s) => rootId(s) === p.id)
  vs.sort((a, b) => versionNo(b) - versionNo(a))
  const shown = vs.find((v) => snippet(v.html)) ?? p // a new blank version has nothing to show yet
  return { ...p, html: shown.html, updated_at: vs.map((v) => v.updated_at).sort().pop()! }
}).sort((a, b) => b.updated_at.localeCompare(a.updated_at))

/** Projects homepage. A project = one script plus its footage and timeline. */
export function Home({ signOut }: { signOut?: () => void }) {
  const [projects, setProjects] = useState<Script[] | null>(null)
  const [members, setMembers] = useState<Member[]>([])
  const [filter, setFilter] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    store.listScripts().then((all) => setProjects(toProjects(all))).catch((e) => setErr(e.message))
    store.listMembers().then(setMembers).catch((e) => setErr(e.message))
  }, [])

  const saveMember = async (m: Member) => {
    setMembers((xs) => (xs.some((x) => x.id === m.id) ? xs.map((x) => (x.id === m.id ? m : x)) : [...xs, m]))
    try { await store.saveMember(m) } catch (e: any) { setErr(e.message ?? String(e)) }
  }
  const removeMember = async (m: Member) => {
    if (!confirm(`Remove ${m.name} from the team? Their projects become unassigned.`)) return
    try {
      await store.deleteMember(m.id)
      setMembers((xs) => xs.filter((x) => x.id !== m.id))
      setProjects((xs) => xs && xs.map((p) => (p.assignee_id === m.id ? { ...p, assignee_id: null } : p)))
      if (filter === m.id) setFilter(null)
    } catch (e: any) { setErr(e.message ?? String(e)) }
  }
  const byId = Object.fromEntries(members.map((m) => [m.id, m]))
  const counts: Record<string, number> = {}
  for (const p of projects ?? []) if (p.status !== 'done' && p.assignee_id) counts[p.assignee_id] = (counts[p.assignee_id] ?? 0) + 1

  const create = async (file?: File) => {
    setBusy(true); setErr('')
    try {
      const t = new Date().toISOString()
      let title = 'Untitled project', html = '<p></p>'
      if (file) { html = await parseScriptFile(file); title = file.name.replace(/\.[^.]+$/, '') }
      else { const n = prompt('Project name', title); if (n === null) return; title = n.trim() || title }
      const s: Script = { id: crypto.randomUUID(), title, html, status: 'in_progress', assignee_id: filter, created_at: t, updated_at: t }
      await store.saveScript(s, file)
      openProject(s.id)
    } catch (e: any) { setErr(e.message ?? String(e)) }
    finally { setBusy(false) }
  }

  const save = async (p: Script, fields: Partial<Pick<Script, 'title' | 'status' | 'assignee_id'>>) => {
    setProjects((xs) => xs && xs.map((x) => (x.id === p.id ? { ...x, ...fields } : x)))
    try { await store.patchScript(p.id, fields) } catch (e: any) { setErr(e.message ?? String(e)) }
  }
  const rename = (p: Script) => { const n = prompt('Rename project', p.title); if (n?.trim()) save(p, { title: n.trim() }) }
  const setStatus = (p: Script, status: Script['status']) => save(p, { status })
  const remove = async (p: Script) => {
    if (!confirm(`Delete "${p.title}" with all its versions, comments, footage list and timelines?`)) return
    try { await store.deleteScript(p.id); setProjects((xs) => xs && xs.filter((x) => x.id !== p.id)) }
    catch (e: any) { setErr(e.message ?? String(e)) }
  }

  const shown = (projects ?? []).filter((p) => !filter || p.assignee_id === filter)
  const running = shown.filter((p) => p.status !== 'done')
  const done = shown.filter((p) => p.status === 'done')

  const Card = ({ p }: { p: Script }) => (
    <div className="proj" onClick={() => openProject(p.id)}>
      <div className="proj-top">
        <strong>{p.title}</strong>
        <span className={'badge' + (p.status === 'done' ? ' done' : '')}>{p.status === 'done' ? 'Done' : 'In progress'}</span>
      </div>
      <p className="muted proj-snip">{snippet(p.html) || 'Empty script'}</p>
      <div className="proj-foot" onClick={(e) => e.stopPropagation()}>
        <label className="assignee" title="Assign to a team member">
          {p.assignee_id && byId[p.assignee_id] ? <Avatar m={byId[p.assignee_id]} size={20} /> : <span className="avatar empty-av" style={{ width: 20, height: 20 }}>+</span>}
          <select value={p.assignee_id ?? ''} onChange={(e) => save(p, { assignee_id: e.target.value || null })}>
            <option value="">Unassigned</option>
            {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </label>
        <span className="muted small">{ago(p.updated_at)}</span>
        <span className="spacer" />
        <button onClick={() => rename(p)}>Rename</button>
        {p.status === 'done'
          ? <button onClick={() => setStatus(p, 'in_progress')}>Reopen</button>
          : <button onClick={() => setStatus(p, 'done')}>Mark done</button>}
        <button className="danger" onClick={() => remove(p)}>Delete</button>
      </div>
    </div>
  )

  return (
    <div className="app home"
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault() }}
      onDrop={(e) => { const f = e.dataTransfer.files[0]; if (f) { e.preventDefault(); create(f) } }}>
      <header>
        <strong>Draft Maker</strong>
        <span className="muted">Projects</span>
        <span className="spacer" />
        <button className="primary" onClick={() => fileInput.current?.click()} disabled={busy}>{busy ? 'Importing…' : 'New from script'}</button>
        <button onClick={() => create()} disabled={busy}>Blank project</button>
        <input ref={fileInput} type="file" hidden accept=".docx,.pdf,.txt"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) create(f); e.target.value = '' }} />
        {cloud && <button onClick={() => openBackups()} title="Version history and backups">Backups</button>}
        {!cloud && <span className="muted">Local mode</span>}
        {signOut && <button onClick={signOut}>Sign out</button>}
      </header>
      {err && <div className="err bar">{err}</div>}
      <div className="home-wrap">
      <div className="home-body">
        {filter && byId[filter] && <div className="filter-bar">Showing projects for <strong>{byId[filter].name}</strong> <button className="ghost" onClick={() => setFilter(null)}>Show all</button></div>}
        {projects === null ? <p className="muted">Loading projects…</p> : projects.length === 0 ? (
          <div className="empty" onClick={() => fileInput.current?.click()}>
            <p>No projects yet. Drop a script here or click to start one.</p>
            <p className="muted">DOCX, PDF or TXT</p>
          </div>
        ) : (<>
          <section>
            <h2>In progress <span className="muted">{running.length}</span></h2>
            {running.length ? <div className="proj-grid">{running.map((p) => <Card key={p.id} p={p} />)}</div>
              : <p className="muted">Nothing in progress.</p>}
          </section>
          <section>
            <h2>Done <span className="muted">{done.length}</span></h2>
            {done.length ? <div className="proj-grid">{done.map((p) => <Card key={p.id} p={p} />)}</div>
              : <p className="muted">No finished projects yet. Mark one done from its card or the editor.</p>}
          </section>
        </>)}
      </div>
      <TeamPanel members={members} counts={counts} filter={filter} setFilter={setFilter} onSave={saveMember} onDelete={removeMember} />
      </div>
    </div>
  )
}
