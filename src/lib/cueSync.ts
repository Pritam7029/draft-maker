import type { Editor } from '@tiptap/react'
import { closeHistory } from '@tiptap/pm/history'
import type { Node as PMNode } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import { arrange, narrationLines } from '../narration/lines'
import { inTurns, keepTurns, slackOf } from '../timeline/turns'
import { applyCues, longestInOrder, orderPassages, removeItems, type Cue } from '../timeline/ops'
import { tl } from '../timeline/store'
import type { Clip, TimelineData, TLClip } from '../timeline/types'
import { clipByName, cueText, matchTyped, parseRange, sameTime } from './cues'

/** A stretch of footage to put at the top-level block at `pos`: in its place, or under it. */
export interface Placement { pos: number; replace: boolean; clipId: string; name: string; in: number; out: number }

interface Block { pos: number; node: PMNode; id: string | null }
const META = 'cueSync'

export function footageBlocks(doc: PMNode): Block[] {
  const out: Block[] = []
  doc.descendants((node, pos) => {
    if (node.type.name === 'footage') { out.push({ pos, node, id: node.attrs.cueId }); return false }
    return !node.isTextblock
  })
  return out
}
const clipFor = (b: Block, clips: Clip[]) => clips.find((c) => c.id === b.node.attrs.clipId) ?? clipByName(clips, b.node.attrs.name)
const byStart = (v: TLClip[]) => [...v].sort((a, b) => a.start - b.start)

/**
 * Keeps footage blocks in the script and A-roll clips on the timeline the same, both ways.
 * A block and its clip share one id. TimelineData.cues remembers the last agreed state, so on opening
 * a project it is clear which side changed.
 * Moving blocks around in the script waits for saveOrder(); everything else syncs right away.
 */
export function createCueSync(editor: Editor, scriptId: string, onUnlinked: (n: number) => void, onPending: (p: boolean) => void) {
  let ready = false, applying = false, touched = false
  let timer: number | undefined
  let known = new Set<string>() // in both the script and the timeline
  let ignored = new Set<string>() // on the timeline only, until the user decides
  let pending = false // block order differs from the timeline until the user saves it
  let before: PMNode | null = null // the script before blocks were first dragged
  let lastVideo: TLClip[] | null = null, lastClips: Clip[] | null = null

  const dispatch = (tr: Transaction) => { if (tr.docChanged) editor.view.dispatch(tr.setMeta(META, true).setMeta('addToHistory', false)) }

  /** Every block needs its own id. `adopt` first looks for the clip a rewritten block used to belong to. */
  const giveIds = (adopt: boolean) => {
    const { tr } = editor.state, { data } = tl.get()
    const blocks = footageBlocks(tr.doc), seen = new Set<string>()
    const loose: Block[] = []
    for (const b of blocks) { if (b.id && !seen.has(b.id)) seen.add(b.id); else loose.push(b) }
    const orphans = byStart(data.video).filter((v) => !seen.has(v.id))
    const wanted = loose.map((b) => ({ b, clip: clipFor(b, data.clips), r: parseRange(b.node.textContent), id: '' }))
    const take = (test: (v: TLClip, w: (typeof wanted)[0]) => boolean) => {
      for (const w of wanted) {
        if (w.id) continue
        const i = orphans.findIndex((v) => v.clipId === w.clip?.id && test(v, w))
        if (i >= 0) w.id = orphans.splice(i, 1)[0].id
      }
    }
    if (adopt) {
      take((v, w) => !!w.r && sameTime(v.in, w.r.in) && sameTime(v.out, w.r.out))
      take((v, w) => !!w.r && v.in < w.r.out && v.out > w.r.in)
    }
    for (const w of wanted) tr.setNodeAttribute(w.b.pos, 'cueId', w.id || crypto.randomUUID())
    dispatch(tr)
  }

  const finish = () => {
    const { data } = tl.get(), blocks = footageBlocks(editor.state.doc)
    const onTl = new Set(data.video.map((v) => v.id))
    known = new Set(blocks.map((b) => b.id!).filter((id) => onTl.has(id)))
    ignored = new Set([...ignored].filter((id) => !known.has(id)))
    const text = new Map(blocks.map((b) => [b.id!, b.node.textContent]))
    const order = byStart(data.video).map((v) => v.id).filter((id) => known.has(id))
    const differs = order.join() !== blocks.map((b) => b.id!).filter((id) => known.has(id)).join()
    if (before?.eq(editor.state.doc)) before = null // the move was undone
    pending = differs || !!before
    onPending(pending)
    const cues = order.map((id) => ({ id, t: text.get(id)! }))
    if (JSON.stringify(cues) !== JSON.stringify(data.cues ?? []) || differs !== !!data.orderPending)
      tl.update((d) => ({ ...d, cues, orderPending: differs || undefined }))
    lastVideo = tl.get().data.video; lastClips = tl.get().data.clips
    onUnlinked(data.video.filter((v) => ignored.has(v.id)).length)
  }

  /** Script → timeline. `keep` = blocks whose clip should be left as it is on the timeline. */
  const toTimeline = (opts: { keep?: Set<string>; remove: boolean; reorder: boolean }) => {
    const { data } = tl.get()
    const blocks = footageBlocks(editor.state.doc), here = new Set(blocks.map((b) => b.id))
    const cues: Cue[] = []
    for (const b of blocks) {
      const cur = data.video.find((v) => v.id === b.id)
      const clip = clipFor(b, data.clips), r = parseRange(b.node.textContent)
      const max = clip?.duration ?? Infinity
      if (cur && (opts.keep?.has(cur.id) || !clip || !r || r.in >= max - 0.05)) cues.push(cur)
      else if (clip && r && r.in < max - 0.05) cues.push({ id: b.id!, clipId: clip.id, in: r.in, out: Math.min(r.out, max) })
    }
    const gone = new Set(opts.remove ? [...known].filter((id) => !here.has(id)) : [])
    tl.update((d) => {
      const n = applyCues(d, cues, gone, opts.reorder)
      if (n === d || !inTurns(d)) return n
      // New or reordered blocks: the script says which lines they go between
      const had = new Set(d.video.map((v) => v.id))
      if (opts.reorder || n.video.some((v) => !had.has(v.id))) return arrange(n, narrationLines(editor.getHTML()), slackOf(d))
      return keepTurns(d, n, [], true)
    })
  }

  /** Timeline → script. */
  const toScript = (reorder: boolean) => {
    const { data } = tl.get(), { schema, selection } = editor.state
    const { tr } = editor.state
    const video = byStart(data.video), onTl = new Map(video.map((v) => [v.id, v]))
    const find = (id: string) => footageBlocks(tr.doc).find((b) => b.id === id)

    for (const b of footageBlocks(tr.doc).reverse()) {
      const v = onTl.get(b.id!)
      if (!v) {
        // Deleted on the timeline. If the whole file left the footage bin, the note stays in the script.
        if (known.has(b.id!) && clipFor(b, data.clips)) tr.delete(b.pos, b.pos + b.node.nodeSize)
        continue
      }
      const r = parseRange(b.node.textContent)
      const typing = editor.isFocused && selection.from > b.pos && selection.to < b.pos + b.node.nodeSize
      if (!r && typing) continue
      if (!r || !sameTime(r.in, v.in) || !sameTime(r.out, v.out))
        tr.replaceWith(b.pos + 1, b.pos + 1 + b.node.content.size, schema.text(cueText(v), b.node.firstChild?.marks))
      const clip = data.clips.find((c) => c.id === v.clipId)
      if (clip && (b.node.attrs.clipId !== clip.id || b.node.attrs.name !== clip.name))
        tr.setNodeMarkup(b.pos, undefined, { ...b.node.attrs, clipId: clip.id, name: clip.name })
    }

    /** Put a block where clip `v` falls among its neighbours; at the cursor if that fits. */
    const insert = (v: TLClip, node: PMNode, useCursor: boolean) => {
      const i = video.indexOf(v)
      const prev = video.slice(0, i).reverse().map((x) => find(x.id)).find(Boolean)
      const next = video.slice(i + 1).map((x) => find(x.id)).find(Boolean)
      const last = tr.doc.lastChild!
      const end = tr.doc.content.size - (last.type.name === 'paragraph' && !last.content.size ? last.nodeSize : 0)
      const lo = prev ? prev.pos + prev.node.nodeSize : 0, hi = next ? next.pos : end
      let at = prev ? lo : hi
      if (useCursor && touched) {
        const $c = tr.doc.resolve(tr.mapping.map(selection.to))
        const c = $c.depth ? $c.after(1) : $c.pos
        if (c >= lo && c <= hi) at = c
      }
      tr.insert(at, node)
    }
    for (const v of video) {
      if (find(v.id) || ignored.has(v.id)) continue
      const clip = data.clips.find((c) => c.id === v.clipId)
      insert(v, schema.nodes.footage.create({ cueId: v.id, clipId: v.clipId, name: clip?.name ?? '' }, schema.text(cueText(v))), true)
    }

    if (!reorder) return dispatch(tr)
    // Same order as on the timeline
    const inDoc = footageBlocks(tr.doc).map((b) => b.id!).filter((id) => onTl.has(id))
    const want = video.map((v) => v.id).filter((id) => inDoc.includes(id))
    const stay = longestInOrder(inDoc, want)
    const moving = want.filter((id) => !stay.has(id)).map((id) => {
      const b = find(id)!
      tr.delete(b.pos, b.pos + b.node.nodeSize)
      return b
    })
    for (const b of moving) insert(onTl.get(b.id!)!, b.node, false)
    dispatch(tr)
  }

  const guarded = (fn: () => void) => { if (applying) return; applying = true; try { fn() } finally { applying = false } }
  const canRun = () => ready && !editor.isDestroyed && tl.get().scriptId === scriptId && tl.get().loaded

  const push = () => {
    window.clearTimeout(timer); timer = undefined
    if (!canRun()) return
    guarded(() => { giveIds(false); toTimeline({ remove: true, reorder: false }); toScript(false); finish() })
  }

  /** The script or timeline was just loaded: work out what changed since both last agreed. */
  const load = () => {
    window.clearTimeout(timer); timer = undefined
    const st = tl.get()
    if (editor.isDestroyed || st.scriptId !== scriptId || !st.loaded) return
    guarded(() => {
      ready = true
      giveIds(true)
      const base = new Map((st.data.cues ?? []).map((c) => [c.id, c.t]))
      const blocks = footageBlocks(editor.state.doc), ids = blocks.map((b) => b.id!)
      const onTl = new Set(st.data.video.map((v) => v.id))
      ignored = new Set([...onTl].filter((id) => !ids.includes(id)))
      known = new Set(ids.filter((id) => base.has(id)))
      const deleted = known.size && blocks.some((b) => known.has(b.id!) && !onTl.has(b.id!))
      if (deleted) toScript(false) // clips deleted while the script wasn't open
      const same = ids.filter((id) => base.has(id)).join() === [...base.keys()].filter((id) => ids.includes(id)).join()
      const keep = new Set(blocks.filter((b) => base.get(b.id!) === b.node.textContent).map((b) => b.id!))
      toTimeline({ keep, remove: false, reorder: !same && !st.data.orderPending })
      toScript(!st.data.orderPending)
      finish()
    })
  }

  const onTimeline = () => {
    if (applying || tl.inGesture()) return
    const st = tl.get()
    if (st.scriptId !== scriptId || !st.loaded) return
    if (!ready) return load()
    if (st.data.video === lastVideo && st.data.clips === lastClips) return
    const footageCame = st.data.clips !== lastClips
    if (timer !== undefined) push()
    guarded(() => {
      toScript(!pending)
      if (footageCame) { finish(); toTimeline({ remove: false, reorder: false }) } // blocks that were waiting for their clip
      finish()
    })
  }

  /** Turn a hand-typed line such as "interview.mp4 0:30-0:43" into a footage block. */
  const convertTyped = (onEnter: boolean): boolean => {
    if (!canRun()) return false
    const { $from, empty } = editor.state.selection
    const p = $from.parent
    if (!empty || p.type.name !== 'paragraph' || $from.depth !== 1 || (onEnter && $from.parentOffset < p.content.size)) return false
    const m = matchTyped(p.textContent), { clips } = tl.get().data
    if (!m || !clips.length || (!m.name && !onEnter)) return false
    const r = parseRange(m.time)
    const clip = m.name ? clipByName(clips, m.name) : defaultClip(clips, $from.before())
    if (!r || (m.name && !clip)) return false
    const { tr, schema } = editor.state, pos = $from.before()
    const node = schema.nodes.footage.create({ cueId: crypto.randomUUID(), clipId: clip?.id ?? null, name: clip?.name ?? '' }, schema.text(cueText(r)))
    tr.replaceWith(pos, pos + p.nodeSize, node)
    editor.view.dispatch(tr)
    if (onEnter) {
      const after = pos + node.nodeSize
      editor.chain().insertContentAt(after, { type: 'paragraph' }).setTextSelection(after + 1).run()
    } else editor.commands.setTextSelection(pos + node.nodeSize - 1)
    return true
  }
  /** No file named: use the clip of the footage block above, or the only clip there is. */
  const defaultClip = (clips: Clip[], pos: number) => {
    const above = footageBlocks(editor.state.doc).filter((b) => b.pos < pos).pop()
    return (above && clipFor(above, clips)) ?? (clips.length === 1 ? clips[0] : undefined)
  }

  const onEdit = ({ transaction }: { transaction: Transaction }) => {
    if (transaction.getMeta(META)) return
    window.clearTimeout(timer)
    timer = window.setTimeout(() => { convertTyped(false); push() }, 600)
  }
  const onFocus = () => { touched = true }
  editor.on('update', onEdit)
  editor.on('focus', onFocus)
  const unsub = tl.subscribe(onTimeline)
  load()

  return {
    load, convertTyped,
    /** Finish a pending script → timeline update now. */
    flush() { if (timer !== undefined) push() },
    /** Call right before a block is moved by hand. */
    beforeMove() { before ??= editor.state.doc },
    /** Make the timeline follow the order of the blocks. */
    saveOrder() {
      if (timer !== undefined) push()
      if (!canRun()) return
      const lines: string[] = []
      editor.state.doc.descendants((n) => { if (n.isTextblock && n.type.name !== 'footage') lines.push(n.textContent); return !n.isTextblock })
      guarded(() => {
        before = null
        tl.beginGesture() // one undo step
        toTimeline({ remove: true, reorder: true })
        tl.update((d) => orderPassages(d, lines))
        tl.endGesture()
        finish()
      })
    },
    /**
     * Put many footage blocks in the script, and their clips on the timeline, in one step.
     * It is undone in the script (↶): undoing only the timeline would delete the blocks and leave the
     * lines they replaced missing. Returns false if the script is no longer `doc`.
     */
    place(doc: PMNode, clips: (have: Clip[]) => Clip[], places: Placement[]): boolean {
      if (!canRun() || timer !== undefined || !editor.state.doc.eq(doc)) return false
      guarded(() => {
        tl.update((d) => ({ ...d, clips: clips(d.clips) }))
        const { tr, schema } = editor.state
        const at = new Map<number, Placement[]>()
        for (const p of places) at.set(p.pos, [...(at.get(p.pos) ?? []), p])
        for (const [pos, list] of [...at].sort((a, b) => b[0] - a[0])) {
          const top = doc.nodeAt(pos)!
          let comment = undefined as PMNode['marks'][number] | undefined // a comment on a replaced line moves to its first block
          if (list[0].replace) top.descendants((n) => { comment ??= n.marks.find((m) => m.type.name === 'comment') })
          const nodes = list.map((p, i) => schema.nodes.footage.create({ cueId: crypto.randomUUID(), clipId: p.clipId, name: p.name }, schema.text(cueText(p), !i && comment ? [comment] : [])))
          let end = pos + top.nodeSize
          if (list[0].replace) tr.replaceWith(pos, end, nodes)
          else {
            for (let n = doc.nodeAt(end); n?.type.name === 'footage'; n = end < doc.content.size ? doc.nodeAt(end) : null) end += n.nodeSize
            tr.insert(end, nodes)
          }
        }
        if (tr.docChanged) editor.view.dispatch(closeHistory(tr).setMeta(META, true))
        toTimeline({ remove: true, reorder: false }); toScript(false); finish()
        if (places.length) tl.clearUndo()
      })
      return true
    },
    /** Add a footage block at a top-level position. */
    insertBlock(pos: number, clip?: { id: string; name: string }, range?: { in: number; out: number }) {
      const { tr, schema } = editor.state
      const c = clip ?? defaultClip(tl.get().data.clips, pos)
      tr.insert(pos, schema.nodes.footage.create({ cueId: crypto.randomUUID(), clipId: c?.id ?? null, name: c?.name ?? '' }, range ? schema.text(cueText(range)) : null))
      editor.view.dispatch(tr)
      if (range) push()
      else editor.chain().focus().setTextSelection(pos + 1).run()
    },
    addUnlinked() { ignored.clear(); guarded(() => { toScript(false); finish() }) },
    removeUnlinked() { const ids = ignored; tl.update((d: TimelineData) => keepTurns(d, removeItems(d, ids, true), [], true)) },
    destroy() {
      if (timer !== undefined) push()
      unsub(); editor.off('update', onEdit); editor.off('focus', onFocus)
    },
  }
}
export type CueSync = ReturnType<typeof createCueSync>
