import { useEffect, useMemo, useRef, useState } from 'react'
import { useApp } from '../state/AppContext'
import { tl } from '../timeline/store'
import { insertClip } from '../timeline/ops'
import { clipUrl, ensureServiceWorker } from '../timeline/drive'
import {
  DND_REF, canTimeline, classifyLink, deleteRef, ensureRefClip, filterRefs, fmtClock, linkStart, loadRefs,
  parseTime, refRange, saveRef, thumbOf, uploadFile, useRefs, youtubeId, type Ref,
} from '../refs/store'

/** Searchable, tagged library of playable reference clips (stored in Supabase). */
export function ReferencesPanel() {
  const { refs, loaded, error } = useRefs()
  const [q, setQ] = useState('')
  const [tags, setTags] = useState<string[]>([])
  const [sel, setSel] = useState<string | null>(null)
  const [editing, setEditing] = useState<Ref | 'new' | null>(null)
  const search = useRef<HTMLInputElement>(null)
  // 'cards' = thumbnails list, 'times' = compact timestamp list; listHidden collapses tags + list (preview only)
  const [view, setView] = useState<'cards' | 'times'>(() => (localStorage.getItem('draftmaker:refview') as 'times') || 'cards')
  const [listHidden, setListHidden] = useState(false)
  const setViewP = (v: 'cards' | 'times') => { setView(v); localStorage.setItem('draftmaker:refview', v) }

  const active = q.trim() !== '' || tags.length > 0
  const shown = useMemo(() => filterRefs(refs, q, tags), [refs, q, tags])
  // Main tags (first tag of each ref, e.g. the editing code); once something is picked, also the variant tags of the matches.
  const allTags = useMemo(() => {
    const n = new Map<string, number>()
    const src = active ? shown : refs
    src.forEach((r) => (active ? r.tags : r.tags.slice(0, 1)).forEach((t) => n.set(t, (n.get(t) ?? 0) + 1)))
    tags.forEach((t) => n.set(t, n.get(t) ?? 0))
    return [...n.entries()].sort((a, b) => Number(tags.includes(b[0])) - Number(tags.includes(a[0])) || a[0].localeCompare(b[0]))
  }, [refs, shown, active, tags])
  const groups = useMemo(() => {
    const g = new Map<string, Ref[]>()
    shown.forEach((r) => { const k = r.category || 'Uncategorised'; g.set(k, [...(g.get(k) ?? []), r]) })
    return [...g.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [shown])
  const current = refs.find((r) => r.id === sel) ?? null
  const toggleTag = (t: string) => setTags((x) => (x.includes(t) ? x.filter((y) => y !== t) : [...x, t]))

  if (editing) return <RefForm initial={editing === 'new' ? null : editing} onDone={(id) => { setEditing(null); if (id) setSel(id) }} />

  return (
    <div className="panel-body col refs" onKeyDown={(e) => {
      if (e.key === '/' && (e.target as HTMLElement).tagName !== 'INPUT') { e.preventDefault(); search.current?.focus() }
    }} tabIndex={-1}>
      <div className="rf-top">
        <input ref={search} className="rf-search" placeholder="Search refs, #tags, notes…  ( / )" value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape') { setQ(''); setTags([]) } if (e.key === 'Enter' && shown[0]) setSel(shown[0].id) }} />
        {(q || tags.length > 0) && <button title="Clear (Esc)" onClick={() => { setQ(''); setTags([]) }}>✕</button>}
        <button className="primary" onClick={() => setEditing('new')}>+ Add</button>
      </div>
      <div className="rf-views">
        <div className="seg">
          <button className={view === 'cards' ? 'on' : ''} onClick={() => { setViewP('cards'); setListHidden(false) }}>List</button>
          <button className={view === 'times' ? 'on' : ''} onClick={() => { setViewP('times'); setListHidden(false) }}>Timestamps</button>
        </div>
        <span className="spacer" />
        <button className="ghost small" onClick={() => setListHidden(!listHidden)}>{listHidden ? 'Show list' : 'Hide list'}</button>
      </div>
      {!listHidden && view === 'cards' && allTags.length > 0 && (
        <div className={`rf-tags ${active ? '' : 'big'}`}>
          {allTags.map(([t, n]) => (
            <button key={t} className={`rf-tag ${tags.includes(t) ? 'on' : ''}`} onClick={() => toggleTag(t)}>#{t} <span className="muted">{n}</span></button>
          ))}
        </div>
      )}
      {current && <RefPreview key={current.id} r={current} onEdit={() => setEditing(current)} onClose={() => setSel(null)} onTag={toggleTag} />}
      {!listHidden && view === 'times' && (
        <div className="rf-list rf-times">
          {shown.length === 0 && <p className="muted small pad">{refs.length ? 'Nothing matches.' : 'No references yet.'}</p>}
          {shown.map((r) => (
            <div key={r.id} className={`rf-time ${r.id === sel ? 'sel' : ''}`} onClick={() => setSel(r.id === sel ? null : r.id)}
              draggable={canTimeline(r)} onDragStart={(e) => canTimeline(r) && dragRef(e, r)}>
              <span className="tc">{fmtClock(r.start_sec)}{r.end_sec ? `–${fmtClock(r.end_sec)}` : ''}</span>
              <span className="nm">{r.title}</span>
              {r.tags[0] && <span className="muted small">#{r.tags[0]}</span>}
            </div>
          ))}
        </div>
      )}
      {!listHidden && view === 'cards' && <div className={`rf-list ${active ? '' : 'idle'}`}>
        {error && <div className="err small">{error} <button className="small" onClick={() => loadRefs(true)}>Retry</button></div>}
        {!loaded && <p className="muted small">Loading…</p>}
        {loaded && refs.length === 0 && <p className="muted small pad">No references yet. Click <b>+ Add</b> to upload a clip or paste a YouTube / Drive link.</p>}
        {loaded && active && shown.length === 0 && <p className="muted small pad">Nothing matches.</p>}
        {active && groups.map(([cat, items]) => (
          <section key={cat}>
            <h4 className="rf-cat">{cat} <span className="muted">{items.length}</span></h4>
            {items.map((r) => <RefRow key={r.id} r={r} sel={r.id === sel} onClick={() => setSel(r.id === sel ? null : r.id)} />)}
          </section>
        ))}
      </div>}
    </div>
  )
}

function dragRef(e: React.DragEvent, r: Ref) {
  e.dataTransfer.setData(DND_REF, JSON.stringify({ ...r, ...refRange(r) }))
  e.dataTransfer.effectAllowed = 'copy'
}

function RefRow({ r, sel, onClick }: { r: Ref; sel: boolean; onClick: () => void }) {
  const th = thumbOf(r)
  const drag = canTimeline(r)
  return (
    <div className={`rf-row ${sel ? 'sel' : ''}`} onClick={onClick} draggable={drag} onDragStart={(e) => drag && dragRef(e, r)}
      title={drag ? 'Click to play, drag onto the timeline' : 'Click to play (YouTube refs can’t go on the timeline)'}>
      {th ? <img src={th} referrerPolicy="no-referrer" alt="" draggable={false} /> : <div className="fp-thumb">{r.source === 'upload' ? '🎞' : '▶'}</div>}
      <div className="fp-meta">
        <div className="fp-name">{r.title}</div>
        <div className="muted small rf-sub">
          {r.source === 'youtube' ? 'YouTube' : r.source === 'drive' ? 'Drive' : r.source === 'upload' ? 'Upload' : 'Link'}
          {r.start_sec > 0 || r.end_sec ? ` · ${fmtClock(r.start_sec)}${r.end_sec ? '–' + fmtClock(r.end_sec) : ''}` : ''}
          {r.tags.length > 0 && <> · {r.tags.map((t) => '#' + t).join(' ')}</>}
        </div>
      </div>
    </div>
  )
}

function RefPreview({ r, onEdit, onClose, onTag }: { r: Ref; onEdit: () => void; onClose: () => void; onTag: (t: string) => void }) {
  const { current } = useApp()
  const v = useRef<HTMLVideoElement>(null)
  const [loop, setLoop] = useState(true)
  const [, rerender] = useState(0)
  useEffect(() => { if (r.source === 'drive') ensureServiceWorker().then(() => rerender((n) => n + 1)) }, [r.source])
  const range = refRange(r)
  const yt = youtubeId(r.url)
  const src = r.source === 'drive'
    ? clipUrl({ id: r.id, name: r.title, origin: 'drive', driveId: r.drive_id ?? undefined, resourceKey: r.resource_key ?? undefined })
    : r.source === 'youtube' ? null : r.url

  const ytSrc = yt && `https://www.youtube.com/embed/${yt}?autoplay=1&rel=0&start=${Math.floor(r.start_sec)}${r.end_sec ? `&end=${Math.ceil(r.end_sec)}` : ''}${loop && r.end_sec ? `&loop=1&playlist=${yt}` : ''}`
  const onTime = () => {
    const el = v.current
    if (!el || !r.end_sec) return
    if (el.currentTime >= r.end_sec) { if (loop) el.currentTime = r.start_sec; else el.pause() }
  }
  const addToTimeline = () => tl.update((d) => { const x = ensureRefClip(d, r); return insertClip(x.data, x.clipId, range.in, range.out) })
  const remove = async () => { if (confirm(`Delete reference "${r.title}"?`)) { await deleteRef(r); onClose() } }

  return (
    <div className="rf-preview">
      <div className="rf-screen">
        {yt ? <iframe src={ytSrc!} allow="autoplay; encrypted-media; picture-in-picture" allowFullScreen title={r.title} />
          : src ? <video ref={v} src={src} controls autoPlay playsInline onTimeUpdate={onTime}
              onLoadedMetadata={() => { if (v.current && r.start_sec) v.current.currentTime = r.start_sec }} />
          : <div className="fp-noplay muted">Add a Google API key in Footage ⚙ (or sign in) to play Drive refs.</div>}
      </div>
      <div className="rf-info">
        <div className="rf-title"><b>{r.title}</b>{r.category && <span className="muted small"> · {r.category}</span>}</div>
        {r.notes && <div className="rf-notes small">{r.notes}</div>}
        <div className="rf-tags">{r.tags.map((t) => <button key={t} className="rf-tag small" onClick={() => onTag(t)}>#{t}</button>)}</div>
        <div className="fp-io">
          <label className="small"><input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} /> Loop</label>
          <a className="small" href={r.url} target="_blank" rel="noreferrer">Open ↗</a>
          <span className="spacer" />
          {canTimeline(r) && current && <>
            <span className="drag-chip" draggable onDragStart={(e) => dragRef(e, r)} title="Drag onto the timeline">⠿ Drag</span>
            <button onClick={addToTimeline} title={r.end_sec ? '' : 'No out point: adds 10 s'}>+ Timeline</button>
          </>}
          <button onClick={onEdit}>Edit</button>
          <button onClick={remove}>Delete</button>
          <button onClick={onClose} title="Close">✕</button>
        </div>
      </div>
    </div>
  )
}

function RefForm({ initial, onDone }: { initial: Ref | null; onDone: (id?: string) => void }) {
  const { refs } = useRefs()
  const [mode, setMode] = useState<'link' | 'file'>(initial?.source === 'upload' ? 'file' : 'link')
  const [title, setTitle] = useState(initial?.title ?? '')
  const [category, setCategory] = useState(initial?.category ?? '')
  const [tags, setTags] = useState(initial?.tags.join(', ') ?? '')
  const [notes, setNotes] = useState(initial?.notes ?? '')
  const [link, setLink] = useState(initial && initial.source !== 'upload' ? initial.url : '')
  const [file, setFile] = useState<File | null>(null)
  const [inT, setIn] = useState(initial?.start_sec ? fmtClock(initial.start_sec) : '')
  const [outT, setOut] = useState(initial?.end_sec ? fmtClock(initial.end_sec) : '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const cats = useMemo(() => [...new Set(refs.map((r) => r.category).filter(Boolean))].sort(), [refs])
  const known = useMemo(() => [...new Set(refs.flatMap((r) => r.tags))].sort(), [refs])

  const onLink = (s: string) => {
    setLink(s)
    const t = linkStart(s)
    if (t && !inT) setIn(fmtClock(t))
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr('')
    const id = initial?.id ?? crypto.randomUUID()
    const start = parseTime(inT) ?? 0
    const end = parseTime(outT)
    if (end !== null && end <= start) return setErr('Out must be after In')
    if (!title.trim()) return setErr('Give it a title')
    let base: Pick<Ref, 'source' | 'url' | 'drive_id' | 'resource_key' | 'storage_path'>
    setBusy(true)
    try {
      if (mode === 'file') {
        if (file) { const u = await uploadFile(id, file); base = { source: 'upload', url: u.url, storage_path: u.path, drive_id: null, resource_key: null } }
        else if (initial?.source === 'upload') base = { source: 'upload', url: initial.url, storage_path: initial.storage_path, drive_id: null, resource_key: null }
        else throw new Error('Pick a video file')
      } else {
        const k = classifyLink(link.trim())
        if (!k) throw new Error('Paste a YouTube link, a Google Drive file link, or a direct video URL')
        base = { ...k, url: link.trim(), storage_path: null, drive_id: k.drive_id ?? null, resource_key: k.resource_key ?? null }
      }
      await saveRef({
        id, title: title.trim(), category: category.trim(), tags: tags.split(/[,#\n]/), notes: notes.trim(),
        start_sec: start, end_sec: end, created_at: initial?.created_at ?? new Date().toISOString(), ...base,
      })
      onDone(id)
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <form className="panel-body pad rf-form" onSubmit={submit}>
      <h3>{initial ? 'Edit reference' : 'Add reference'}</h3>
      <div className="rf-mode">
        <button type="button" className={mode === 'link' ? 'on' : ''} onClick={() => setMode('link')}>Link</button>
        <button type="button" className={mode === 'file' ? 'on' : ''} onClick={() => setMode('file')}>Upload file</button>
      </div>
      {mode === 'link'
        ? <label>YouTube / Drive / video URL<input value={link} onChange={(e) => onLink(e.target.value)} placeholder="https://youtu.be/…?t=95" autoFocus /></label>
        : <label>Video file (up to 50 MB){initial?.source === 'upload' && !file && <span className="muted small"> · keeping current file</span>}
            <input type="file" accept="video/*" onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f); if (f && !title) setTitle(f.name.replace(/\.[^.]+$/, '')) }} /></label>}
      <div className="rf-pair">
        <label>In<input value={inT} onChange={(e) => setIn(e.target.value)} placeholder="0:00" /></label>
        <label>Out<input value={outT} onChange={(e) => setOut(e.target.value)} placeholder="end" /></label>
      </div>
      <label>Title<input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Bodycam freeze + zoom" /></label>
      <label>Category<input value={category} onChange={(e) => setCategory(e.target.value)} list="rf-cats" placeholder="e.g. Interrogation" /></label>
      <datalist id="rf-cats">{cats.map((c) => <option key={c} value={c} />)}</datalist>
      <label>Tags (comma separated)<input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="zoom, freeze frame, bodycam" /></label>
      {known.length > 0 && <div className="rf-tags">{known.map((t) => <button type="button" key={t} className="rf-tag small"
        onClick={() => setTags((x) => (x.split(',').map((y) => y.trim()).includes(t) ? x : (x.trim() ? x.replace(/,?\s*$/, ', ') : '') + t))}>#{t}</button>)}</div>}
      <label>Notes<textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="When to use it, how it was done…" /></label>
      {err && <div className="err small">{err}</div>}
      <div className="fp-io">
        <button type="submit" className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        <button type="button" onClick={() => onDone()}>Cancel</button>
      </div>
    </form>
  )
}
