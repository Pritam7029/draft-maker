import { useEffect, useMemo, useRef, useState } from 'react'
import { useApp } from '../state/AppContext'
import { tl, useTimeline } from '../timeline/store'
import { insertClip } from '../timeline/ops'
import { clipUrl, ensureServiceWorker, fetchSource, getConfig, hasLocalUrl, parseDriveLink, setConfig, setLocalUrl, signedIn, signIn } from '../timeline/drive'
import { DND_CLIP, fmtTime, type Chunk, type Clip, type ClipDrag, type FootageSource } from '../timeline/types'
import { Filmstrip } from '../timeline/Filmstrip'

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
    if (!getConfig().apiKey && !signedIn()) {
      setShowCfg(true)
      setErr('Google Drive needs an API key before it can list a folder. Paste it in the settings below (⚙), then click Add again.')
      return
    }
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
        <button title="Add video files from this computer" onClick={() => fileInput.current?.click()}>Files</button>
        <button title="Google settings" className={showCfg ? 'on' : ''} onClick={() => setShowCfg(!showCfg)}>⚙</button>
        <input ref={fileInput} type="file" multiple hidden accept="video/*,audio/*" onChange={(e) => { if (e.target.files) addLocal(e.target.files); e.target.value = '' }} />
      </div>
      {showCfg && <DriveSettings onSignIn={doSignIn} />}
      {(err || busy) && <div className={`fp-msg ${err ? 'err' : 'muted'}`}>{err || busy}</div>}
      {data.sources.length > 0 && (
        <div className="fp-sources">
          {data.sources.map((s) => (
            <span key={s.id} className={`chip ${s.error ? 'bad' : ''}`} title={s.error || s.url}>
              {s.label}{s.error && ' ⚠'}
              <button title="Reload" onClick={() => refresh(s)}>↻</button>
              <button title="Remove" onClick={() => removeSource(s.id)}>✕</button>
            </span>
          ))}
          {getConfig().clientId && !signedIn() && <button className="small" onClick={doSignIn}>Sign in with Google</button>}
        </div>
      )}
      {data.sources.filter((s) => s.error).map((s) => (
        <div key={s.id} className="fp-msg err">Couldn't load "{s.label}": {s.error} <button className="small" onClick={() => refresh(s)}>Retry</button></div>
      ))}
      <div className="fp-split">
        <div className="fp-list">
          {data.clips.length > 0 && <input className="fp-filter" placeholder={`Search ${data.clips.length} clips…`} value={filter} onChange={(e) => setFilter(e.target.value)} />}
          {data.clips.length === 0 && (
            <div className="muted fp-empty">
              <p>Paste a Drive folder link above to pull in its videos, or click Files to add videos from this computer.</p>
              {!getConfig().apiKey && !getConfig().clientId && <p>Drive needs a Google API key first: click ⚙.</p>}
            </div>
          )}
          {shown.map((c) => (
            <div key={c.id} className={`fp-clip ${c.id === sel ? 'sel' : ''}`} onClick={() => setSel(c.id)} draggable
              onDragStart={(e) => {
                const p: ClipDrag = { clipId: c.id, in: 0, out: c.duration ?? 5 }
                e.dataTransfer.setData(DND_CLIP, JSON.stringify(p)); e.dataTransfer.effectAllowed = 'copy'
              }}>
              {c.thumb ? <img src={c.thumb} referrerPolicy="no-referrer" alt="" onError={(e) => (e.currentTarget.style.visibility = 'hidden')} /> : <span className="fp-thumb" />}
              <div className="fp-meta">
                <div className="fp-name" title={c.name}>{c.name}</div>
                <div className="muted small">{c.duration ? fmtTime(c.duration) : '–'}{c.folder ? ` · ${c.folder}` : ''}{c.origin === 'local' && !hasLocalUrl(c.id) ? ' · needs relink' : ''}</div>
                {!!c.chunks?.length && (
                  <div className="chunks mini">
                    {c.chunks.map((k, i) => (
                      <span key={k.id} className="chunk" draggable title={`Chunk ${i + 1}: drag onto the timeline`}
                        onDragStart={(e) => { e.stopPropagation(); e.dataTransfer.setData(DND_CLIP, JSON.stringify({ clipId: c.id, in: k.in, out: k.out })); e.dataTransfer.effectAllowed = 'copy' }}>
                        {fmtTime(k.in)}–{fmtTime(k.out)}
                      </span>
                    ))}
                  </div>
                )}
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

/** Source monitor: play a clip, pick a chunk (filmstrip drag, I/O keys or quick-grab), save chunks, send them to the timeline. */
function SourcePlayer({ clip }: { clip: Clip }) {
  const v = useRef<HTMLVideoElement>(null)
  const [range, setRange] = useState<{ in: number; out: number } | null>(null)
  const [now, setNow] = useState(0)
  const [err, setErr] = useState('')
  const url = clipUrl(clip)
  const dur = clip.duration ?? 0
  const chunks = clip.chunks ?? []

  const onMeta = () => {
    const d = v.current?.duration
    if (d && isFinite(d) && Math.abs((clip.duration ?? 0) - d) > 0.05)
      tl.update((x) => ({ ...x, clips: x.clips.map((c) => (c.id === clip.id ? { ...c, duration: d, width: c.width ?? v.current!.videoWidth, height: c.height ?? v.current!.videoHeight } : c)) }))
  }
  const t = () => v.current?.currentTime ?? 0
  const seek = (x: number) => { const el = v.current; if (el && el.paused) el.currentTime = x }
  const markIn = () => setRange((r) => ({ in: t(), out: r && r.out > t() ? r.out : Math.min(dur, t() + 5) }))
  const markOut = () => setRange((r) => ({ in: r && r.in < t() ? r.in : Math.max(0, t() - 5), out: t() }))
  const grab = (n: number) => { const a = t(); setRange({ in: a, out: Math.min(dur || a + n, a + n) }) }
  const valid = range && range.out - range.in > 0.05 ? range : null
  const payload: ClipDrag = valid ? { clipId: clip.id, ...valid } : { clipId: clip.id, in: 0, out: dur || 5 }
  const setChunks = (f: (c: Chunk[]) => Chunk[]) => tl.update((d) => ({ ...d, clips: d.clips.map((c) => (c.id === clip.id ? { ...c, chunks: f(c.chunks ?? []) } : c)) }))
  const save = () => { if (valid) setChunks((c) => [...c, { id: crypto.randomUUID(), ...valid }].sort((a, b) => a.in - b.in)) }
  const add = () => tl.update((d) => insertClip(d, clip.id, payload.in, payload.out))

  // Loop the picked chunk while previewing it
  const onTime = () => {
    const el = v.current
    if (!el) return
    setNow(el.currentTime)
    if (valid && !el.paused && el.currentTime >= valid.out) el.currentTime = valid.in
  }

  return (
    <div className="fp-player" tabIndex={0} onKeyDown={(e) => {
      if ((e.target as HTMLElement).tagName === 'INPUT') return
      const k = e.key.toLowerCase()
      if (k === 'i') markIn()
      else if (k === 'o') markOut()
      else if (k === 'g') grab(5)
      else if (k === 's') save()
      else if (k === 'enter') add()
      else if (k === 'escape') setRange(null)
      else if (k === ' ') { e.preventDefault(); v.current?.paused ? v.current.play() : v.current?.pause() }
    }}>
      {url ? (
        <video ref={v} src={url} controls preload="metadata" onLoadedMetadata={onMeta} onTimeUpdate={onTime}
          onError={() => setErr('Could not play this file in the browser (check sharing, or the codec may be unsupported, e.g. ProRes).')} />
      ) : <div className="fp-noplay muted">{clip.origin === 'local' ? 'Click Files and pick this file again to relink it.' : 'Add an API key or sign in to play.'}</div>}
      {err && <div className="err small">{err}</div>}
      <Filmstrip clipId={clip.id} url={url} dur={dur} range={range} onRange={setRange} onSeek={seek} current={now} />
      <div className="fp-io">
        <button onClick={markIn} title="Mark in (I)">In</button>
        <button onClick={markOut} title="Mark out (O)">Out</button>
        <div className="seg" title="Grab a chunk starting at the current frame (G = 5 s)">
          {[2, 5, 10].map((n) => <button key={n} onClick={() => grab(n)}>{n}s</button>)}
        </div>
        <span className="small muted">{valid ? `${fmtTime(valid.in)} – ${fmtTime(valid.out)} · ${fmtTime(valid.out - valid.in)}` : 'Drag across the strip to pick a chunk'}</span>
        <span className="spacer" />
        <button className="ghost" disabled={!valid} onClick={save} title="Save this chunk to the clip (S)">Save chunk</button>
        <span className="drag-chip" draggable title="Drag onto the timeline"
          onDragStart={(e) => { e.dataTransfer.setData(DND_CLIP, JSON.stringify(payload)); e.dataTransfer.effectAllowed = 'copy' }}>Drag</span>
        <button className="primary" onClick={add} title="Add to the end of the timeline (Enter)">Add</button>
      </div>
      {chunks.length > 0 && (
        <div className="chunks">
          {chunks.map((c, i) => (
            <span key={c.id} className={`chunk ${valid && valid.in === c.in && valid.out === c.out ? 'on' : ''}`} draggable
              title="Click to preview, drag onto the timeline"
              onClick={() => { setRange({ in: c.in, out: c.out }); if (v.current) { v.current.currentTime = c.in; v.current.play().catch(() => {}) } }}
              onDragStart={(e) => { e.dataTransfer.setData(DND_CLIP, JSON.stringify({ clipId: clip.id, in: c.in, out: c.out })); e.dataTransfer.effectAllowed = 'copy' }}>
              <b>{i + 1}</b> {fmtTime(c.in)}–{fmtTime(c.out)}
              <button onClick={(e) => { e.stopPropagation(); setChunks((x) => x.filter((y) => y.id !== c.id)) }}>×</button>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
