import { useEffect, useState } from 'react'
import { openProject, versionHash } from './lib/route'
import { cloud, supabase, versionLabel } from './lib/store'

/**
 * Backups & version history.
 * - Every save of a project, comment, timeline, reference or team member is kept in table `history`.
 * - A full zip of everything (tables + uploaded files) is made daily into the private `backups` bucket.
 */
type Version = { id: number; table_name: string; row_id: string; project_id: string | null; op: string; data: any; created_at: string }
type Zip = { path: string; size: number; created_at: string }

const LABEL: Record<string, string> = { scripts: 'Script', comments: 'Comment', timelines: 'Timeline', reference_clips: 'Reference', team_members: 'Team member' }
const KEY: Record<string, string> = { timelines: 'script_id' }
const when = (iso: string) => new Date(iso).toLocaleString()
const kb = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)
const name = (v: Version) => (v.data?.parent_id ? `${v.data.title} (${versionLabel(v.data)})` : v.data?.title) ?? v.data?.name ?? (v.data?.body ? String(v.data.body).slice(0, 60) : '') ?? ''
const what = (v: Version) => v.op === 'DELETE' ? 'deleted' : v.op === 'INSERT' ? 'created' : v.op === 'SNAPSHOT' ? 'snapshot' : 'saved'

export const backupsProjectFromHash = () => new URLSearchParams(location.hash.split('?')[1] ?? '').get('p')

export function Backups() {
  const [projectId, setProjectId] = useState<string | null>(backupsProjectFromHash)
  const [projects, setProjects] = useState<{ id: string; title: string }[]>([])
  const [versions, setVersions] = useState<Version[] | null>(null)
  const [deleted, setDeleted] = useState<Version[]>([])
  const [zips, setZips] = useState<Zip[] | null>(null)
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')

  const fail = (e: any) => setErr(e?.message ?? String(e))

  const loadZips = async () => {
    const out: Zip[] = []
    const ls = async (prefix: string): Promise<void> => {
      const { data, error } = await supabase!.storage.from('backups').list(prefix, { limit: 1000, sortBy: { column: 'name', order: 'desc' } })
      if (error) throw error
      for (const f of data) {
        const p = prefix ? `${prefix}/${f.name}` : f.name
        if (f.id === null) await ls(p)
        else out.push({ path: p, size: (f.metadata as any)?.size ?? 0, created_at: f.created_at ?? '' })
      }
    }
    await ls('')
    setZips(out.sort((a, b) => b.path.localeCompare(a.path)))
  }

  const loadDeleted = async () => {
    // Latest delete per row, for rows that don't exist any more
    const { data, error } = await supabase!.from('history').select('*').eq('op', 'DELETE').order('id', { ascending: false }).limit(300)
    if (error) throw error
    const seen = new Set<string>(), out: Version[] = []
    for (const v of data as Version[]) {
      const k = v.table_name + v.row_id
      if (seen.has(k)) continue
      seen.add(k)
      const { count } = await supabase!.from(v.table_name).select('*', { count: 'exact', head: true }).eq(KEY[v.table_name] ?? 'id', v.row_id)
      if (!count) out.push(v)
    }
    setDeleted(out)
  }

  useEffect(() => {
    if (!supabase) return
    supabase.from('scripts').select('id,title,parent_id,version_no,version_name').order('updated_at', { ascending: false }).then(({ data }) => {
      const rows = (data ?? []) as { id: string; title: string; parent_id: string | null; version_no: number; version_name: string | null }[]
      const many = new Set(rows.map((r) => r.parent_id))
      const ps = rows.map((r) => ({ id: r.id, title: r.parent_id || many.has(r.id) ? `${r.title} (${versionLabel(r)})` : r.title }))
      setProjects(ps)
      setProjectId((p) => p ?? ps[0]?.id ?? null)
    })
    loadZips().catch(fail)
    loadDeleted().catch(fail)
  }, [])

  useEffect(() => {
    if (!supabase || !projectId) return
    setVersions(null)
    supabase.from('history').select('*').eq('project_id', projectId).in('table_name', ['scripts', 'timelines'])
      .order('id', { ascending: false }).limit(300)
      .then(({ data, error }) => (error ? fail(error) : setVersions(data as Version[])))
  }, [projectId])

  /** Put an old version back. The current version is kept in history too, so this can be undone. */
  const restoreVersion = async (v: Version) => {
    if (!confirm(`Restore this ${LABEL[v.table_name].toLowerCase()} as it was on ${when(v.created_at)}? The current version stays in history.`)) return
    setBusy('v' + v.id); setErr('')
    try {
      const row = { ...v.data }
      if ('updated_at' in row) row.updated_at = new Date().toISOString()
      const { error } = await supabase!.from(v.table_name).upsert(row, { onConflict: KEY[v.table_name] ?? 'id' })
      if (error) throw error
      setMsg(`${LABEL[v.table_name]} restored.`)
      if (v.table_name === 'timelines' || v.table_name === 'scripts') {
        // Reload so open panels pick up the restored data
        location.hash = versionHash(v.project_id!); location.reload()
        return
      }
      await loadDeleted()
    } catch (e) { fail(e) } finally { setBusy('') }
  }

  const call = async (body: object) => {
    const { data, error } = await supabase!.functions.invoke('backup', { body })
    if (error) throw error
    if (data?.error) throw new Error(data.error)
    return data
  }
  const backupNow = async () => {
    setBusy('now'); setErr(''); setMsg('')
    try { const r = await call({}); setMsg(`Backup saved (${kb(r.bytes)}).`); await loadZips() } catch (e) { fail(e) } finally { setBusy('') }
  }
  const download = async (z: Zip) => {
    const { data, error } = await supabase!.storage.from('backups').createSignedUrl(z.path, 600, { download: true })
    if (error) return fail(error)
    location.href = data.signedUrl
  }
  const restoreZip = async (z: Zip) => {
    if (!confirm(`Restore everything from the backup of ${when(z.created_at)}?\n\nAll projects, comments, timelines, references, team and files go back to how they were then. Things created after it are kept, and every overwritten version stays in history.`)) return
    setBusy(z.path); setErr(''); setMsg('')
    try { await call({ action: 'restore', path: z.path }); setMsg('Backup restored.'); await loadDeleted() } catch (e) { fail(e) } finally { setBusy('') }
  }

  return (
    <div className="app home">
      <header>
        <button onClick={() => openProject(null)}>← Projects</button>
        <strong>Backups &amp; history</strong>
        <span className="spacer" />
        {cloud && <button className="primary" onClick={backupNow} disabled={!!busy}>{busy === 'now' ? 'Backing up…' : 'Back up now'}</button>}
      </header>
      {err && <div className="err bar">{err}</div>}
      {msg && <div className="ok bar">{msg}</div>}
      {!cloud ? <div className="home-body"><p className="muted">Backups need Supabase (cloud mode).</p></div> : (
        <div className="home-body backups">
          <section>
            <h2>Version history
              <select value={projectId ?? ''} onChange={(e) => setProjectId(e.target.value)}>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
              </select>
            </h2>
            <p className="muted">Every save of the script and timeline is kept (one version per 2 minutes of editing).</p>
            {!versions ? <p className="muted">Loading…</p> : !versions.length ? <p className="muted">No versions yet.</p> : (
              <table className="bk-table"><tbody>
                {versions.map((v) => (
                  <tr key={v.id}>
                    <td>{when(v.created_at)}</td><td>{LABEL[v.table_name]}</td><td className="muted">{what(v)}</td>
                    <td className="muted">{v.table_name === 'timelines' ? `${v.data?.data?.video?.length ?? 0} clips` : `${(v.data?.html ?? '').replace(/<[^>]+>/g, '').length} chars`}</td>
                    <td>{v.op !== 'DELETE' && <button onClick={() => restoreVersion(v)} disabled={!!busy}>Restore</button>}</td>
                  </tr>))}
              </tbody></table>)}
          </section>

          <section>
            <h2>Deleted items</h2>
            {!deleted.length ? <p className="muted">Nothing deleted.</p> : (
              <table className="bk-table"><tbody>
                {deleted.map((v) => (
                  <tr key={v.id}>
                    <td>{when(v.created_at)}</td><td>{LABEL[v.table_name]}</td><td>{name(v)}</td>
                    <td><button onClick={() => restoreVersion(v)} disabled={!!busy}>Undelete</button></td>
                  </tr>))}
              </tbody></table>)}
          </section>

          <section>
            <h2>Full backups (zip)</h2>
            <p className="muted">Everything (all projects, comments, timelines, references, team, history and uploaded files) is zipped daily. Kept daily for 90 days, then monthly forever.</p>
            {!zips ? <p className="muted">Loading…</p> : !zips.length ? <p className="muted">No backups yet. Click “Back up now”.</p> : (
              <table className="bk-table"><tbody>
                {zips.map((z) => (
                  <tr key={z.path}>
                    <td>{when(z.created_at)}</td><td className="muted">{kb(z.size)}</td>
                    <td><button onClick={() => download(z)}>Download</button> <button onClick={() => restoreZip(z)} disabled={!!busy}>{busy === z.path ? 'Restoring…' : 'Restore'}</button></td>
                  </tr>))}
              </tbody></table>)}
          </section>
        </div>)}
    </div>
  )
}
