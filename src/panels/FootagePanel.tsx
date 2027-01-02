import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { useApp } from '../state/AppContext'
import { tl, useTimeline } from '../timeline/store'
import { insertClip } from '../timeline/ops'
import { StillImage } from '../timeline/StillImage'
import { clipUrl, driveClipLink, driveSourceLink, frameUrl, originalUrl, ensureServiceWorker, fetchSource, getConfig, hasLocalUrl, parseDriveLink, setConfig, signedIn, signIn } from '../timeline/drive'
import { DND_CLIP, STILL_SECONDS, fmtTime, isStill, type Chunk, type Clip, type ClipDrag, type FootageSource } from '../timeline/types'
import { Filmstrip, cachedPoster, posterFrame } from '../timeline/Filmstrip'
import { addUpload, removeUpload, useUploads } from '../timeline/uploads'
import { Spinner, useVideoLoading } from '../timeline/Loading'
import { autoOk, autoProxies, driveError, ensureProxies, proxyKey, requestProxy, setUseProxies, useProxies, cancelAllProxies, clearProxies } from '../timeline/proxy'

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

  useEffect(() => { ensureProxies(); ensureServiceWorker().then(() => rerender((n) => n + 1)) }, [])
  const px = useProxies()
  const up = useUploads(data.clips)
  // Make the 360p copy of the clip you're looking at first
  useEffect(() => { const c = data.clips.find((x) => x.id === sel); if (c && autoOk(c)) requestProxy(c, () => originalUrl(c), true) }, [sel])
  // Every imported clip gets a light 360p copy automatically, so playback stays smooth
  const [swReady, setSwReady] = useState(false)
  useEffect(() => { ensureServiceWorker().then(() => setSwReady(true)) }, [])
  useEffect(() => { if (swReady) autoProxies(data.clips, originalUrl) }, [swReady, data.clips, px.useProxies, px.supported, up.version])
  // Drive thumbnail links expire after a few hours: re-list Drive sources once when the project opens
  const relisted = useRef<string | null>(null)
  useEffect(() => {
    const scriptId = current?.id
    if (!loaded || !scriptId || relisted.current === scriptId || !data.sources.length || !(getConfig().apiKey || signedIn())) return
    relisted.current = scriptId
    ;(async () => { for (const s of data.sources) await refresh(s) })()
  }, [current?.id, loaded, data.sources.length])

  const refresh = async (src: FootageSource) => {
    try {
      const { label, clips } = await fetchSource(src)
      tl.update((d) => {
        // keep durations we already measured for clips that are still there
        // and take over clips that were added from a link in the script, so no file is listed twice
        const mine = (c: Clip) => c.sourceId === src.id || (!c.sourceId && !!c.fromScript && !!c.driveId && clips.some((n) => n.driveId === c.driveId))
        const old = new Map(d.clips.filter(mine).map((c) => [c.driveId, c]))
        const fresh = clips.map((c) => { const o = old.get(c.driveId); return o ? { ...c, id: o.id, duration: c.duration ?? o.duration, chunks: o.chunks, fromScript: o.fromScript } : c })
        return {
          ...d,
          sources: d.sources.map((s) => (s.id === src.id ? { ...s, label, error: undefined } : s)),
          clips: [...d.clips.filter((c) => !mine(c)), ...fresh],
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
    // Files that are also linked in the script stay
    const gone = new Set(d.clips.filter((c) => c.sourceId === id && !c.fromScript).map((c) => c.id))
    return { ...d, sources: d.sources.filter((s) => s.id !== id), clips: d.clips.filter((c) => !gone.has(c.id)).map((c) => (c.sourceId === id ? { ...c, sourceId: undefined, folder: undefined } : c)), video: d.video.filter((v) => !gone.has(v.clipId)) }
  })

  const removeUploaded = (c: Clip) => {
    if (!confirm(`Remove "${c.name}" from this project? Its cuts on the timeline are removed too.`)) return
    removeUpload(c.id)
    if (sel === c.id) setSel(null)
    tl.update((d) => ({ ...d, clips: d.clips.filter((x) => x.id !== c.id), video: d.video.filter((v) => v.clipId !== c.id) }))
  }

  const addLocal = (files: FileList) => {
    tl.update((d) => {
      const clips = [...d.clips]
      for (const f of Array.from(files)) {
        if (!/^(video|audio|image)\//.test(f.type)) continue
        let c = clips.find((x) => x.origin === 'local' && x.name === f.name) // relink by name
        if (!c) { c = { id: crypto.randomUUID(), name: f.name, origin: 'local', mime: f.type, size: f.size, folder: 'Uploads' }; clips.push(c) }
        addUpload(c.id, f)
        if (!c.duration && !isStill(c)) probe(c.id, originalUrl(c)!)
      }
      return { ...d, clips }
    })
  }

  const doSignIn = async () => {
    try { await signIn(); rerender((n) => n + 1); for (const s of tl.get().data.sources) await refresh(s) } catch (e: any) { setErr(e.message) }
  }

  const shown = useMemo(() => {
    const f = filter.toLowerCase()
    const hit = data.clips.filter((c) => !f || c.name.toLowerCase().includes(f) || c.folder?.toLowerCase().includes(f))
    return [...hit.filter((c) => c.fromScript), ...hit.filter((c) => !c.fromScript)]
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
        <button title="Upload videos and images from this computer. They are kept in this browser." onClick={() => fileInput.current?.click()}>Upload</button>
        <button title="Google settings" className={showCfg ? 'on' : ''} onClick={() => setShowCfg(!showCfg)}>⚙</button>
        <input ref={fileInput} type="file" multiple hidden accept="video/*,audio/*,image/*" onChange={(e) => { if (e.target.files) addLocal(e.target.files); e.target.value = '' }} />
      </div>
      {showCfg && <DriveSettings onSignIn={doSignIn} />}
      {(err || busy) && <div className={`fp-msg ${err ? 'err' : 'muted'}`}>{err || busy}</div>}
      {data.sources.length > 0 && (
        <div className="fp-sources">
          {data.sources.map((s) => (
            <span key={s.id} className={`chip ${s.error ? 'bad' : ''}`} title={s.error || s.url}>
              {s.label}{s.error && ' ⚠'}
              <a href={driveSourceLink(s)} target="_blank" rel="noreferrer" title="Open in Google Drive">↗</a>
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
          {px.supported && data.clips.some((c) => proxyKey(c)) && (() => {
            const keys = data.clips.map(proxyKey).filter(Boolean) as string[]
            const done = keys.filter((k) => px.byKey[k]?.status === 'done').length
            const busy = keys.filter((k) => px.byKey[k] && px.byKey[k].status !== 'done' && px.byKey[k].status !== 'error').length
            return (
              <div className="fp-quality">
                <div className="seg" title="360p copies load fast; Original streams the full file from Drive">
                  <button className={px.useProxies ? 'on' : ''} onClick={() => setUseProxies(true)}>360p</button>
                  <button className={!px.useProxies ? 'on' : ''} onClick={() => setUseProxies(false)}>Original</button>
                </div>
                <span className="muted small">{done}/{keys.length} ready{busy ? ` · ${busy} in queue` : ''}</span>
                <span className="spacer" />
                {busy ? <button className="ghost small" onClick={cancelAllProxies}>Stop</button>
                  : done < keys.length && <button className="ghost small" title="Convert every clip to 360p in the background, one at a time"
                    onClick={() => data.clips.forEach((c) => requestProxy(c, () => originalUrl(c)))}>Make all 360p</button>}
                {done > 0 && !busy && <button className="ghost small" title="Delete the 360p copies stored in this browser" onClick={() => { if (confirm('Delete all 360p copies from this browser?')) clearProxies() }}>Clear</button>}
              </div>
            )
          })()}
          {data.clips.length === 0 && (
            <div className="muted fp-empty">
              <p>Paste a Drive folder link above to pull in its videos and images, or click Upload to add files from this computer. “Build from script” on the timeline adds everything your script links to.</p>
              {!getConfig().apiKey && !getConfig().clientId && <p>Drive needs a Google API key first: click ⚙.</p>}
            </div>
          )}
          {shown.map((c, i) => (<Fragment key={c.id}>
            {shown[0].fromScript && (i === 0 || (!c.fromScript && shown[i - 1].fromScript)) && <div className="fp-group">{c.fromScript ? 'From script' : 'Other footage'}</div>}
            <div className={`fp-clip ${c.id === sel ? 'sel' : ''}`} onClick={() => setSel(c.id)} draggable
              onDragStart={(e) => {
                const p: ClipDrag = { clipId: c.id, in: 0, out: c.duration ?? 5 }
                e.dataTransfer.setData(DND_CLIP, JSON.stringify(p)); e.dataTransfer.effectAllowed = 'copy'
              }}>
              <Thumb clip={c} src={c.thumb ?? (isStill(c) ? originalUrl(c) ?? undefined : undefined)} state={proxyKey(c) ? px.byKey[proxyKey(c)!] : undefined} />
              <div className="fp-meta">
                <div className="fp-name" title={c.name}>{c.name}</div>
                <div className="muted small">{isStill(c) ? 'Image' : c.duration ? fmtTime(c.duration) : '–'}{c.folder ? ` · ${c.folder}` : ''}{c.origin === 'local' && !hasLocalUrl(c.id) ? ' · upload again to play here' : ''}</div>
                {up.saving[c.id] && <div className={`small ${up.saving[c.id].status === 'error' ? 'err' : 'muted'}`}>{up.saving[c.id].error ?? `Saving ${Math.round(up.saving[c.id].progress * 100)}%`}</div>}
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
              {driveClipLink(c) && <a className="fp-open" href={driveClipLink(c)!} target="_blank" rel="noreferrer" draggable={false} title="Open in Google Drive" aria-label={`Open ${c.name} in Google Drive`} onClick={(e) => e.stopPropagation()}>↗</a>}
              {c.origin === 'local' && <button className="ghost small fp-del" title="Remove this upload" onClick={(e) => { e.stopPropagation(); removeUploaded(c) }}>✕</button>}
              {c.origin !== 'local' && !c.refId && !c.sourceId && c.fromScript && <button className="ghost small fp-del" title="Remove from this project" onClick={(e) => { e.stopPropagation(); removeUploaded(c) }}>✕</button>}
            </div>
          </Fragment>))}
        </div>
        {selected && isStill(selected) && <StillViewer key={selected.id} clip={selected} />}
        {selected && !isStill(selected) && <SourcePlayer key={selected.id} clip={selected} />}
      </div>
    </div>
  )
}

/** Clip thumbnail with a loading shimmer, plus the 360p status (progress bar / badge). */
function Thumb({ clip, src, state }: { clip: Clip; src?: string; state?: { status: string; progress: number; error?: string } }) {
  const [ok, setOk] = useState<'loading' | 'ok' | 'bad'>(src ? 'loading' : 'bad')
  const [frame, setFrame] = useState<string | null>(() => cachedPoster(clip))
  useEffect(() => { setOk(src ? 'loading' : 'bad') }, [src])
  // No Drive thumbnail (or it failed): grab a frame from the video itself, a few seconds later so a fresh link can arrive first
  useEffect(() => {
    if (ok !== 'bad' || frame || isStill(clip)) return
    let live = true
    const t = setTimeout(() => { posterFrame(clip, frameUrl(clip)).then((f) => live && f && setFrame(f)) }, src ? 4000 : 300)
    return () => { live = false; clearTimeout(t) }
  }, [ok, frame, clip.id])
  const shown = ok !== 'bad' ? src : frame
  return (
    <span className={`thumb ${shown ? ok === 'bad' ? 'ok' : ok : 'loading'}`}>
      {shown && <img src={shown} referrerPolicy="no-referrer" alt="" draggable={false} onLoad={() => setOk((o) => (o === 'bad' ? o : 'ok'))} onError={() => setOk('bad')} />}
      {state?.status === 'done' && <b className="q-badge">360p</b>}
      {state?.status === 'queued' && <b className="q-badge muted">queued</b>}
      {state?.status === 'error' && <b className="q-badge err" title={state.error}>!</b>}
      {state?.status === 'working' && <i className="q-bar" style={{ width: `${Math.round(state.progress * 100)}%` }} />}
    </span>
  )
}

/** A still image: look at it, choose how long it stays on screen, send it to the timeline. */
function StillViewer({ clip }: { clip: Clip }) {
  const [sec, setSec] = useState(STILL_SECONDS)
  const url = originalUrl(clip), drive = driveClipLink(clip)
  return (
    <div className="fp-player">
      {url ? <div className="fp-still"><StillImage clip={clip} /></div>
        : <div className="fp-noplay muted">{clip.origin === 'local' ? 'This image was uploaded on another computer or browser. Click Upload and pick the same file to see it here.' : 'Add an API key or sign in to see it.'}</div>}
      <div className="fp-io">
        <div className="seg" title="How long it stays on screen">
          {[3, 5, 10].map((n) => <button key={n} className={sec === n ? 'on' : ''} onClick={() => setSec(n)}>{n}s</button>)}
        </div>
        <span className="spacer" />
        {drive ? <a className="small" href={drive} target="_blank" rel="noreferrer">Open in Drive ↗</a>
          : url && <a className="small" href={url} target="_blank" rel="noreferrer">Open image ↗</a>}
        <span className="drag-chip" draggable title="Drag onto the timeline"
          onDragStart={(e) => { e.dataTransfer.setData(DND_CLIP, JSON.stringify({ clipId: clip.id, in: 0, out: sec })); e.dataTransfer.effectAllowed = 'copy' }}>Drag</span>
        <button className="primary" onClick={() => tl.update((d) => insertClip(d, clip.id, 0, sec))} title="Add to the end of the timeline">Add</button>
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
  const px = useProxies()
  const url = clipUrl(clip)
  const pk = proxyKey(clip)
  const pstate = pk ? px.byKey[pk] : undefined
  const fast = clip.origin !== 'drive' || pstate?.status === 'done' && px.useProxies
  const dur = clip.duration ?? 0
  const chunks = clip.chunks ?? []
  const loading = useVideoLoading(v, url)
  // When the 360p copy arrives the source switches: keep the same position
  const keepT = useRef(0)
  useEffect(() => { setErr('') }, [url])

  const onMeta = () => {
    const d = v.current?.duration
    if (d && isFinite(d) && Math.abs((clip.duration ?? 0) - d) > 0.05)
      tl.update((x) => ({ ...x, clips: x.clips.map((c) => (c.id === clip.id ? { ...c, duration: d, width: c.width ?? v.current!.videoWidth, height: c.height ?? v.current!.videoHeight } : c)) }))
  }
  const t = () => v.current?.currentTime ?? 0
  const seek = (x: number) => { const el = v.current; if (el && el.paused && !el.seeking && el.readyState >= 1) el.currentTime = x }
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
    keepT.current = el.currentTime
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
        <div className="vid-wrap">
          <video ref={v} src={url} controls preload={fast ? 'auto' : 'metadata'} onLoadedMetadata={() => { onMeta(); if (keepT.current && v.current) v.current.currentTime = keepT.current }} onTimeUpdate={onTime}
            onError={async () => setErr((url && await driveError(url)) || 'Could not play this file in the browser (check sharing, or the codec may be unsupported, e.g. ProRes).')} />
          {loading && !err && <Spinner label={fast ? 'Loading…' : 'Loading original from Drive…'} />}
          {pstate && pstate.status !== 'done' && pstate.status !== 'error' && px.useProxies && (
            <div className="q-note">{pstate.status === 'queued' ? '360p copy queued' : `Making 360p copy · ${Math.round(pstate.progress * 100)}%`}</div>
          )}
        </div>
      ) : <div className="fp-noplay muted">{clip.origin === 'local' ? 'This video was uploaded on another computer or browser. Click Upload and pick the same file to play it here.' : 'Add an API key or sign in to play.'}</div>}
      {err && <div className="err small">{err}</div>}
      <Filmstrip clipId={clip.id} url={fast ? url : frameUrl(clip)} dur={dur} range={range} onRange={setRange} onSeek={seek} current={now} />
      <div className="fp-io">
        <button onClick={markIn} title="Mark in (I)">In</button>
        <button onClick={markOut} title="Mark out (O)">Out</button>
        <div className="seg" title="Grab a chunk starting at the current frame (G = 5 s)">
          {[2, 5, 10].map((n) => <button key={n} onClick={() => grab(n)}>{n}s</button>)}
        </div>
        <span className="small muted">{valid ? `${fmtTime(valid.in)} – ${fmtTime(valid.out)} · ${fmtTime(valid.out - valid.in)}` : 'Drag across the strip to pick a chunk'}</span>
        <span className="spacer" />
        {driveClipLink(clip) && <a className="small" href={driveClipLink(clip)!} target="_blank" rel="noreferrer">Open in Drive ↗</a>}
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
