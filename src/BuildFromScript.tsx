import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Node as PMNode } from '@tiptap/pm/model'
import { cueText, type TimeRange } from './lib/cues'
import type { Placement } from './lib/cueSync'
import { parseClipTime, type ScriptItem } from './lib/links'
import { layLines, narrationLines, strays } from './narration/lines'
import { useApp } from './state/AppContext'
import { existing, openLink, sourceKey, useFile as pickFile, type Media } from './timeline/scriptMedia'
import { tl, useTimelineData } from './timeline/store'
import { STILL_SECONDS, fmtTime, isStill, type Clip } from './timeline/types'

type Source = { status: 'loading' } | { status: 'ok'; media: Media } | { status: 'fail'; error: string }
interface Edit { time?: string; sec?: number; on?: boolean }
const LINK_ONLY = {
  folder: 'This is a folder. Add it in Footage to use its files.',
  youtube: 'YouTube videos can’t be cut here. Replace it with a Drive link.',
} as Record<string, string>

/** Button that reads the links in the script, shows what it found, and then builds the timeline from them. */
export function BuildFromScript({ scriptId }: { scriptId: string }) {
  const { scriptApi } = useApp()
  const [scan, setScan] = useState<{ doc: PMNode; items: ScriptItem[] } | null>(null)
  const [note, setNote] = useState('')
  useEffect(() => {
    if (!note) return
    const t = setTimeout(() => setNote(''), 9000)
    return () => clearTimeout(t)
  }, [note])
  const open = async () => {
    setNote('')
    if (!scriptApi.current) return setNote('Open the Script panel first.')
    const s = await scriptApi.current.scanLinks()
    if (s.items.length) setScan(s)
    else setNote('No links found in this script.')
  }
  return (
    <>
      <button title="Find the video and image links in the script and put them on the timeline" onClick={open}>Build from script</button>
      {scan && createPortal(<Review scriptId={scriptId} scan={scan} onClose={(n) => { setScan(null); setNote(n ?? '') }} />, document.body)}
      {note && createPortal(<div className="save-order bs-note" role="status"><span>{note}</span></div>, document.body)}
    </>
  )
}

function Review({ scriptId, scan, onClose }: { scriptId: string; scan: { doc: PMNode; items: ScriptItem[] }; onClose: (note?: string) => void }) {
  const { scriptApi } = useApp()
  const [sources, setSources] = useState<Record<string, Source>>({})
  const [edits, setEdits] = useState<Record<string, Edit>>({})
  const [onlyFix, setOnlyFix] = useState(false)
  const [speech, setSpeech] = useState(true) // also put the narration lines on the Script track
  const data = useTimelineData(), locked = data.sLocked || data.vLocked, withLines = speech && !locked
  const extra = useMemo(() => strays(data, narrationLines(scriptApi.current?.getHtml() ?? '')), [data.script, scan])
  const [err, setErr] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const live = useRef(true)
  const put = (k: string, s: Source) => { if (live.current) setSources((x) => ({ ...x, [k]: s })) }
  const edit = (k: string, e: Edit) => setEdits((x) => ({ ...x, [k]: { ...x[k], ...e } }))

  const load = async (i: ScriptItem) => {
    const k = sourceKey(i), have = existing(tl.get().data.clips, i)
    if (have) return put(k, { status: 'ok', media: { clip: have, sure: true } })
    put(k, { status: 'loading' })
    try { put(k, { status: 'ok', media: await openLink(i, scriptId) }) } catch (e) { put(k, { status: 'fail', error: (e as Error).message }) }
  }
  useEffect(() => {
    live.current = true
    box.current?.focus()
    const todo = [...new Map(scan.items.filter((i) => ['drive', 'video', 'image'].includes(i.kind)).map((i) => [sourceKey(i), i])).values()]
    // A few at a time, so a long script doesn't flood Google
    for (let n = 0; n < 4; n++) (async () => { for (let i = todo.shift(); i && live.current; i = todo.shift()) await load(i) })()
    return () => { live.current = false }
  }, [])

  const upload = async (i: ScriptItem, f: File | undefined) => {
    if (!f) return
    const k = sourceKey(i), was = sources[k]
    put(k, { status: 'loading' })
    try { put(k, { status: 'ok', media: await pickFile(i, f) }) } catch (e) {
      put(k, was?.status === 'ok' ? was : { status: 'fail', error: (e as Error).message }); setErr((e as Error).message)
    }
  }

  const rows = useMemo(() => scan.items.map((item) => {
    const src = sources[sourceKey(item)], e = edits[item.key] ?? {}
    const clip = src?.status === 'ok' ? src.media.clip : undefined
    const still = clip ? isStill(clip) : item.kind === 'image'
    const time = e.time ?? (item.range ? cueText(item.range) : item.time), sec = e.sec ?? STILL_SECONDS
    let range: TimeRange | null = null, fix = '', info = ''
    const noFile = item.kind === 'page' || item.kind === 'folder' || item.kind === 'youtube'
    if (noFile && !clip) info = LINK_ONLY[item.kind] ?? 'This is a web page. Add a picture to use it.'
    else if (src?.status === 'fail') fix = src.error
    else if (still) {
      if (sec > 0) range = { in: 0, out: sec }; else fix = 'Type how many seconds it stays.'
      if (src?.status === 'ok' && !src.media.sure) info = 'This is the page’s main picture. Check that it’s the one you meant.'
    } else {
      range = parseClipTime(time)
      const d = clip?.duration
      if (!range) fix = time.trim() ? 'The time is unclear. Write it like 23:31 – 23:40.' : 'No time next to this link. Write it like 23:31 – 23:40.'
      else if (d && range.in >= d - 0.05) { fix = `This video is only ${fmtTime(d)} long.`; range = null }
      else if (d && range.out > d) { info = `Ends with the video, at ${fmtTime(d)}.`; range = { in: range.in, out: d } }
    }
    const placed = !!clip && item.below.some((b) => (b.clipId === clip.id || b.name === clip.name)
      && (still || (!!b.range && !!range && b.range.in < range.out && b.range.out > range.in)))
    if (placed) info = 'Already on the timeline.'
    else if (!fix && !info && item.together) info = 'The script wants these on screen together. They go one after another.'
    const ready = !!clip && !!range && !fix
    return { item, src, clip, still, time, sec, range, fix, info, placed, ready, noFile, on: ready && (e.on ?? !placed) }
  }), [scan, sources, edits])

  const loading = rows.some((r) => r.src?.status === 'loading' || (!r.src && !r.noFile))
  const fixes = rows.filter((r) => r.fix).length
  const on = rows.filter((r) => r.on), pics = on.filter((r) => r.still).length, vids = on.length - pics
  const sum = on.reduce((a, r) => a + r.range!.out - r.range!.in, 0)
  const count = (n: number, w: string, many = `${w}s`) => `${n} ${n === 1 ? w : many}`

  const build = () => {
    // Every file the script links to goes in the footage bin, also the ones that aren't placed
    const next: Clip[] = [...tl.get().data.clips]
    const names = new Set(next.map((c) => c.name.toLowerCase()))
    const final = new Map<string, Clip>()
    for (const r of rows) {
      const k = sourceKey(r.item)
      if (!r.clip || final.has(k)) continue
      const at = next.findIndex((c) => c.id === r.clip!.id)
      if (at >= 0) { next[at] = { ...next[at], fromScript: true }; final.set(k, next[at]); continue }
      // Blocks in the script find their file by name, so names must differ
      const [, stem, end] = r.clip.name.match(/^(.*?)(\.[a-z0-9]{2,4})?$/i)!
      let name = r.clip.name
      for (let n = 2; names.has(name.toLowerCase()); n++) name = `${stem} (${n})${end ?? ''}`
      names.add(name.toLowerCase())
      const clip = { ...r.clip, name, fromScript: true }
      next.push(clip); final.set(k, clip)
    }
    const places = on.map((r): Placement => {
      const c = final.get(sourceKey(r.item))!
      // Lines with something still missing keep their text and link
      const replace = r.item.replace && rows.every((x) => x.item.pos !== r.item.pos || x.on)
      return { pos: r.item.pos, replace, clipId: c.id, name: c.name, ...r.range! }
    })
    if (!scriptApi.current?.placeLinks(scan.doc, () => next, places)) return setErr('The script changed while this was open. Close this and try again.')
    let lines = 0
    if (withLines) {
      const l = narrationLines(scriptApi.current.getHtml())
      lines = l.length
      tl.update((d) => layLines(d, l, () => undefined, true))
    }
    const put = [places.length && count(places.length, 'clip or image', 'clips and images'), lines && count(lines, 'narration line')].filter(Boolean).join(' and ')
    onClose(!put ? 'Files added to Footage.' : `${put} placed on the timeline.${places.length ? ' To undo, press ↶ above the script.' : ''}`)
  }

  return (
    <div className="bs-back" onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') onClose() }} onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
      <div className="bs" ref={box} role="dialog" aria-modal="true" aria-label="Build timeline from script" tabIndex={-1}>
        <div className="bs-head">
          <h2>Build timeline from script</h2>
          <span className="spacer" />
          {(fixes > 0 || onlyFix) && <label className="small"><input type="checkbox" checked={onlyFix} onChange={(e) => setOnlyFix(e.target.checked)} /> Only show what needs fixing ({fixes})</label>}
          <p className="muted small">Nothing changes until you press the button below. Untick anything you don’t want.</p>
        </div>
        <div className="bs-list">
          {rows.filter((r) => !onlyFix || r.fix).map((r) => {
            const { item, clip } = r, busy = r.src?.status === 'loading' || (!r.src && !r.noFile)
            const thumb = clip?.thumb
            const canUpload = (item.kind === 'image' || item.kind === 'page') && !busy && (!clip || (r.src?.status === 'ok' && !r.src.media.sure))
            return (
              <div key={item.key} className={`bs-row ${r.fix ? 'fix' : ''}`}>
                <input type="checkbox" aria-label={`Place ${clip?.name ?? item.text}`} checked={r.on} disabled={!r.ready} onChange={(e) => edit(item.key, { on: e.target.checked })} />
                {thumb ? <img src={thumb} referrerPolicy="no-referrer" alt="" /> : <span className="bs-pic">{busy ? 'Loading…' : r.still ? 'Image' : clip ? 'Video' : 'Link'}</span>}
                <div className="bs-what">
                  <div className="bs-name"><a href={item.href} target="_blank" rel="noreferrer">{clip?.name ?? item.href.replace(/^https?:\/\/(www\.)?/, '')}</a></div>
                  <div className="bs-say muted small" title={item.text}>{item.text}</div>
                  {r.fix && <div className="err small">{r.fix} {r.src?.status === 'fail' && <button className="small" onClick={() => load(item)}>Try again</button>}</div>}
                  {r.info && <div className="muted small">{r.info}</div>}
                </div>
                <div className="bs-time">
                  {canUpload && <>
                    <input value="" onChange={() => {}} placeholder="Paste picture here" aria-label="Paste a picture" onPaste={(e) => { e.preventDefault(); const f = [...e.clipboardData.files][0]; if (f) upload(item, f); else setErr('Copy the picture itself (right-click → Copy image), then paste it.') }} />
                    <label className="bs-up">Upload<input type="file" hidden accept="image/*" onChange={(e) => { upload(item, e.target.files?.[0]); e.target.value = '' }} /></label>
                  </>}
                  {r.still && clip && <label className="small"><input type="number" min={0.5} step={0.5} value={r.sec || ''} onChange={(e) => edit(item.key, { sec: Number(e.target.value) })} /> seconds</label>}
                  {!r.still && !r.noFile && <input value={r.time} placeholder="0:00 – 0:00" aria-label="Start and end time" onChange={(e) => edit(item.key, { time: e.target.value })} />}
                </div>
              </div>
            )
          })}
          {onlyFix && !fixes && <p className="muted pad">Everything is fixed.</p>}
        </div>
        <div className="bs-foot">
          <span className="small">{loading ? 'Opening links…' : `${count(vids, 'clip')} and ${count(pics, 'image')}, ${fmtTime(sum)} in total`}</span>
          <label className="small" title="Clips and narration take turns, in the order of the script"><input type="checkbox" checked={withLines} disabled={locked} onChange={(e) => setSpeech(e.target.checked)} /> {locked ? 'Unlock the A-roll and Script tracks to add narration lines' : `Add narration lines${withLines && extra ? ` (replaces ${count(extra, 'block')} on the Script track)` : ''}`}</label>
          {err && <span className="err small" role="alert">{err}</span>}
          <span className="spacer" />
          <button onClick={() => onClose()}>Cancel</button>
          <button className="primary" disabled={loading || (!withLines && !rows.some((r) => r.clip))} onClick={build}>{on.length || loading || withLines ? 'Place on timeline' : 'Add to Footage'}</button>
        </div>
      </div>
    </div>
  )
}
