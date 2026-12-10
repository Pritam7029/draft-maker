import { useEffect, useMemo, useRef, useState } from 'react'
import { useApp } from '../state/AppContext'
import { tl, useTimeline } from '../timeline/store'
import { insertClip } from '../timeline/ops'
import { clipUrl, ensureServiceWorker, fetchSource, getConfig, hasLocalUrl, parseDriveLink, setConfig, setLocalUrl, signedIn, signIn } from '../timeline/drive'
import { DND_CLIP, fmtTime, type Clip, type ClipDrag, type FootageSource } from '../timeline/types'

/** Footage bin: Drive folder/file links (or local files), clip list, source player with in/out marks. */
export function FootagePanel() {
  const { current } = useApp()
  const { data, loaded } = useTimeline(current?.id)
  const [links, setLinks] = useState('')
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [filter, setFilter] = useState('')
  const [sel, setSel] = useState<string | null>(null)
  const [showCfg, setShowCfg] = useState(false)
  const [, rerender] = useState(0)
  const fileInput = useRef<HTMLInputElement>(null)

  useEffect(() => { ensureServiceWorker().then(() => rerender((n) => n + 1)) }, [])

  const refresh = async (src: FootageSource) => {
    try {
      const { label, clips } = await fetchSource(src)
      tl.update((d) => {
        // keep durations we already measured for clips that are still there
        const old = new Map(d.clips.filter((c) => c.sourceId === src.id).map((c) => [c.driveId, c]))
        const fresh = clips.map((c) => { const o = old.get(c.driveId); return o ? { ...c, id: o.id, duration: c.duration ?? o.duration } : c })
        return {
          ...d,
          sources: d.sources.map((s) => (s.id === src.id ? { ...s, label, error: undefined } : s)),
          clips: [...d.clips.filter((c) => c.sourceId !== src.id), ...fresh],
        }
      })
    } catch (e: any) {
      tl.update((d) => ({ ...d, sources: d.sources.map((s) => (s.id === src.id ? { ...s, error: e.message } : s)) }))
    }
  }

  const addLinks = async () => {
    setErr('')
    const lines = links.split(/[\s,]+/).filter(Boolean)
    const bad: string[] = []
    const added: FootageSource[] = []
    for (const l of lines) {
      const p = parseDriveLink(l)
      if (!p) { bad.push(l); continue }
      if (data.sources.some((s) => s.driveId === p.id)) continue
      added.push({ id: crypto.randomUUID(), url: l, label: p.kind === 'folder' ? 'Folder…' : 'File…', driveId: p.id, kind: p.kind, resourceKey: p.resourceKey })
    }
    if (bad.length) setErr(`Not a Drive link: ${bad.join(', ')}`)
    if (!added.length) return
    tl.update((d) => ({ ...d, sources: [...d.sources, ...added] }))
    setLinks('')
    setBusy('Loading from Drive…')
    for (const s of added) await refresh(s)
    setBusy('')
  }

  const removeSource = (id: string) => tl.update((d) => {
    const gone = new Set(d.clips.filter((c) => c.sourceId === id).map((c) => c.id))
    return { ...d, sources: d.sources.filter((s) => s.id !== id), clips: d.clips.filter((c) => !gone.has(c.id)), video: d.video.filter((v) => !gone.has(v.clipId)) }
  })

  const addLocal = (files: FileList) => {
    tl.update((d) => {
      const clips = [...d.clips]
      for (const f of Array.from(files)) {
        if (!f.type.startsWith('video/') && !f.type.startsWith('audio/')) continue
        let c = clips.find((x) => x.origin === 'local' && x.name === f.name) // relink by name
        if (!c) { c = { id: crypto.randomUUID(), name: f.name, origin: 'local', mime: f.type, size: f.size, folder: 'Local files' }; clips.push(c) }
        const url = URL.createObjectURL(f)
        setLocalUrl(c.id, url)
        if (!c.duration) probe(c.id, url)
      }
      return { ...d, clips }
    })
  }

  const doSignIn = async () => {
    try { await signIn(); rerender((n) => n + 1); for (const s of tl.get().data.sources) await refresh(s) } catch (e: any) { setErr(e.message) }
  }

  const shown = useMemo(() => {
    const f = filter.toLowerCase()
    return data.clips.filter((c) => !f || c.name.toLowerCase().includes(f) || c.folder?.toLowerCase().includes(f))
  }, [data.clips, filter])
  const selected = data.clips.find((c) => c.id === sel)

  if (!current) return <div className="panel-body pad"><p className="muted">Open or upload a script first. Each script has its own footage and timeline.</p></div>
  if (!loaded) return <div className="panel-body pad"><p className="muted">Loading…</p></div>

  return (
    <div className="panel-body col footage">
      <div className="fp-add">
        <textarea rows={1} placeholder="Paste Google Drive folder or file links (one per line)…" value={links}
          onChange={(e) => setLinks(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); addLinks() } }} />
        <button className="primary" onClick={addLinks} disabled={!links.trim()}>Add</button>
        <button title="Add video files from this computer" onClick={() => fileInput.current?.click()}>💻</button>
        <button title="Google settings" className={showCfg ? 'on' : ''} onClick={() => setShowCfg(!showCfg)}>⚙</button>
        <input ref={fileInput} type="file" multiple hidden accept="video/*,audio/*" onChange={(e) => { if (e.target.files) addLocal(e.target.files); e.target.value = '' }} />
      </div>
      {showCfg && <DriveSettings onSignIn={doSignIn} />}
      {(err || busy) && <div className={`fp-msg ${err ? 'err' : 'muted'}`}>{err || busy}</div>}
      {data.sources.length > 0 && (
        <div className="fp-sources">
          {data.sources.map((s) => (
            <span key={s.id} className={`chip ${s.error ? 'bad' : ''}`} title={s.error || s.url}>
              {s.kind === 'folder' ? '📁' : '🎞'} {s.label}{s.error && ' ⚠'}
              <button title="Reload" onClick={() => refresh(s)}>↻</button>
              <button title="Remove" onClick={() => removeSource(s.id)}>✕</button>
            </span>
          ))}
          {getConfig().clientId && !signedIn() && <button className="small" onClick={doSignIn}>Sign in with Google</button>}
        </div>
      )}
      <div className="fp-split">
        <div className="fp-list">
          {data.clips.length > 0 && <input className="fp-filter" placeholder={`Search ${data.clips.length} clips…`} value={filter} onChange={(e) => setFilter(e.target.value)} />}
          {data.clips.length === 0 && (
            <div className="muted fp-empty">
              <p>Paste a Drive folder link above to pull in its videos, or click 💻 to add files from this computer.</p>
              {!getConfig().apiKey && !getConfig().clientId && <p>Drive needs a Google API key first: click ⚙.</p>}
            </div>
          )}
          {shown.map((c) => (
            <div key={c.id} className={`fp-clip ${c.id === sel ? 'sel' : ''}`} onClick={() => setSel(c.id)} draggable
              onDragStart={(e) => {
                const p: ClipDrag = { clipId: c.id, in: 0, out: c.duration ?? 5 }
                e.dataTransfer.setData(DND_CLIP, JSON.stringify(p)); e.dataTransfer.effectAllowed = 'copy'
              }}>
              {c.thumb ? <img src={c.thumb} referrerPolicy="no-referrer" alt="" onError={(e) => (e.currentTarget.style.visibility = 'hidden')} /> : <span className="fp-thumb">🎞</span>}
              <div className="fp-meta">
                <div className="fp-name" title={c.name}>{c.name}</div>
                <div className="muted small">{c.duration ? fmtTime(c.duration) : '–'}{c.folder ? ` · ${c.folder}` : ''}{c.origin === 'local' && !hasLocalUrl(c.id) ? ' · needs relink 💻' : ''}</div>
              </div>
            </div>
          ))}
        </div>
        {selected && <SourcePlayer key={selected.id} clip={selected} />}
      </div>
    </div>
  )
}

/** Read duration/size of a local file without playing it. */
function probe(clipId: string, url: string) {
  const v = document.createElement('video')
  v.preload = 'metadata'
  v.onloadedmetadata = () => {
    if (isFinite(v.duration)) tl.update((d) => ({ ...d, clips: d.clips.map((c) => (c.id === clipId ? { ...c, duration: v.duration, width: v.videoWidth, height: v.videoHeight } : c)) }))
    v.removeAttribute('src')
  }
  v.src = url
}

function DriveSettings({ onSignIn }: { onSignIn: () => void }) {
  const [cfg, setCfg] = useState(getConfig())
  const save = (c: typeof cfg) => { setCfg(c); setConfig(c) }
  return (
    <div className="fp-cfg">
      <label>Google API key <input value={cfg.apiKey} placeholder="AIza…" onChange={(e) => save({ ...cfg, apiKey: e.target.value.trim() })} /></label>
      <label>OAuth client ID <span className="muted">(only for private folders)</span>
        <input value={cfg.clientId} placeholder="….apps.googleusercontent.com" onChange={(e) => save({ ...cfg, clientId: e.target.value.trim() })} /></label>
      <div className="row">
        <span className="muted small">Saved in this browser. Folders shared as "Anyone with the link" only need the API key.</span>
        {cfg.clientId && <button onClick={onSignIn}>{signedIn() ? 'Signed in ✓' : 'Sign in with Google'}</button>}
      </div>
    </div>
  )
}

/** Source monitor: play a clip, mark in/out (I / O keys), then drag or add the range to the timeline. */
function SourcePlayer({ clip }: { clip: Clip }) {
  const v = useRef<HTMLVideoElement>(null)
  const [inT, setIn] = useState(0)
  const [outT, setOut] = useState<number | null>(null)
  const [err, setErr] = useState('')
  const url = clipUrl(clip)
  const dur = clip.duration ?? 0
  const out = outT ?? dur

  const onMeta = () => {
    const d = v.current?.duration
    if (d && isFinite(d) && Math.abs((clip.duration ?? 0) - d) > 0.05)
      tl.update((x) => ({ ...x, clips: x.clips.map((c) => (c.id === clip.id ? { ...c, duration: d, width: c.width ?? v.current!.videoWidth, height: c.height ?? v.current!.videoHeight } : c)) }))
  }
  const markIn = () => { const t = v.current?.currentTime ?? 0; setIn(t); if (outT !== null && outT <= t) setOut(null) }
  const markOut = () => { const t = v.current?.currentTime ?? 0; if (t > inT) setOut(t) }
  const range: ClipDrag = { clipId: clip.id, in: inT, out: out > inT ? out : dur }

  return (
    <div className="fp-player" tabIndex={0} onKeyDown={(e) => {
      if ((e.target as HTMLElement).tagName === 'INPUT') return
      if (e.key === 'i') markIn()
      else if (e.key === 'o') markOut()
      else if (e.key === ' ') { e.preventDefault(); v.current?.paused ? v.current.play() : v.current?.pause() }
    }}>
      {url ? (
        <video ref={v} src={url} controls preload="metadata" onLoadedMetadata={onMeta}
          onError={() => setErr('Could not play this file in the browser (check sharing, or the codec may be unsupported, e.g. ProRes).')} />
      ) : <div className="fp-noplay muted">{clip.origin === 'local' ? 'Click 💻 and pick this file again to relink it.' : 'Add an API key or sign in to play.'}</div>}
      {err && <div className="err small">{err}</div>}
      <div className="fp-io">
        <button onClick={markIn} title="Mark in (I)">[ In</button>
        <button onClick={markOut} title="Mark out (O)">Out ]</button>
        <span className="small">{fmtTime(range.in)} → {fmtTime(range.out)} ({fmtTime(range.out - range.in)})</span>
        <span className="spacer" />
        <span className="drag-chip" draggable title="Drag onto the timeline"
          onDragStart={(e) => { e.dataTransfer.setData(DND_CLIP, JSON.stringify(range)); e.dataTransfer.effectAllowed = 'copy' }}>⠿ Drag</span>
        <button className="primary" disabled={!(range.out > range.in)} onClick={() => tl.update((d) => insertClip(d, clip.id, range.in, range.out))}>+ Timeline</button>
      </div>
    </div>
  )
}
