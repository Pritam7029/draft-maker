import { useEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import { Extension } from '@tiptap/react'
import { TextSelection, type Transaction } from '@tiptap/pm/state'
import type { Node as PMNode } from '@tiptap/pm/model'
import { DND_REF, canTimeline, ensureRefClip, type Ref } from './refs/store'
import { tl } from './timeline/store'
import { DND_CLIP, type ClipDrag } from './timeline/types'
import type { CueSync } from './lib/cueSync'

/** Top-level block under the cursor. */
const currentBlock = (editor: Editor) => {
  const { $from, from } = editor.state.selection
  const pos = $from.depth ? $from.before(1) : from
  const node = editor.state.doc.nodeAt(pos)
  return node ? { pos, node } : null
}
/** Position right after the block that holds the cursor. */
export const afterCurrentBlock = (editor: Editor) => {
  const b = currentBlock(editor)
  return b ? b.pos + b.node.nodeSize : editor.state.doc.content.size
}

/** Swap a block with its neighbour. */
function moveBlock(editor: Editor, pos: number, dir: -1 | 1): boolean {
  const { tr, doc, selection } = editor.state
  const node = doc.nodeAt(pos)
  const $p = doc.resolve(pos)
  const other = dir < 0 ? $p.nodeBefore : doc.resolve(pos + (node?.nodeSize ?? 0)).nodeAfter
  if (!node || !other) return false
  const to = dir < 0 ? pos - other.nodeSize : pos + other.nodeSize
  tr.delete(pos, pos + node.nodeSize).insert(to, node)
  const offset = selection.from - pos
  if (offset > 0 && offset < node.nodeSize) tr.setSelection(TextSelection.near(tr.doc.resolve(to + offset)))
  editor.view.dispatch(tr.scrollIntoView())
  return true
}

export const BlockKeys = Extension.create<{ beforeMove: () => void }>({
  name: 'blockKeys',
  addOptions: () => ({ beforeMove: () => {} }),
  addKeyboardShortcuts() {
    const move = (dir: -1 | 1) => () => { const b = currentBlock(this.editor); this.options.beforeMove(); return !!b && moveBlock(this.editor, b.pos, dir) }
    return { 'Alt-ArrowUp': move(-1), 'Alt-ArrowDown': move(1) }
  },
})

const hasBreaks = (n: PMNode) => { let y = false; n.forEach((c) => { if (c.type.name === 'hardBreak') y = true }); return n.type.name === 'paragraph' && y }

/** Turn a paragraph with line breaks into one block per line. */
function splitLines(editor: Editor, pos: number) {
  const node = editor.state.doc.nodeAt(pos)
  if (!node) return
  const lines: PMNode[][] = [[]]
  node.forEach((c) => { if (c.type.name === 'hardBreak') lines.push([]); else lines[lines.length - 1].push(c) })
  const out = lines.filter((l) => l.length).map((l) => node.type.create(node.attrs, l))
  if (out.length) editor.view.dispatch(editor.state.tr.replaceWith(pos, pos + node.nodeSize, out))
}

type Hover = { pos: number; top: number; height: number; breaks: boolean }
type Drag = { pos: number; node: PMNode; ghost: HTMLElement; dx: number; dy: number; x: number; y: number }

/** Block handles (drag, comment, delete) beside the block under the mouse, and dropping footage between blocks. */
export function ScriptBlocks({ editor, sync, onComment, children }: {
  editor: Editor; sync: { current: CueSync | null }; onComment: () => void; children: React.ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const stop = useRef<(() => void) | null>(null) // cancels the block drag in progress
  const [hover, setHover] = useState<Hover | null>(null)
  const [drop, setDrop] = useState<{ pos: number; y: number } | null>(null)

  // Positions go stale when the text changes
  useEffect(() => {
    const clear = ({ transaction }: { transaction: Transaction }) => { if (transaction.docChanged) { stop.current?.(); setHover(null) } }
    editor.on('transaction', clear)
    return () => { stop.current?.(); editor.off('transaction', clear) }
  }, [editor])

  const blocks = () => {
    const el = box.current!, off = el.scrollTop - el.getBoundingClientRect().top
    const out: { pos: number; node: PMNode; dom: HTMLElement; top: number; bottom: number }[] = []
    editor.state.doc.forEach((node, pos) => {
      const dom = editor.view.nodeDOM(pos)
      if (!(dom instanceof HTMLElement)) return
      const r = dom.getBoundingClientRect()
      out.push({ pos, node, dom, top: r.top + off, bottom: r.bottom + off })
    })
    return out
  }
  const yOf = (e: { clientY: number }) => e.clientY - box.current!.getBoundingClientRect().top + box.current!.scrollTop
  const blockAt = (y: number) => blocks().find((x) => y >= x.top - 3 && y <= x.bottom + 3)

  const onMove = (e: React.MouseEvent) => {
    if (e.buttons || (e.target as HTMLElement).closest('.blk-act')) return
    const b = blockAt(yOf(e))
    if (b?.pos === hover?.pos && b?.top === hover?.top) return
    setHover(b ? { pos: b.pos, top: b.top, height: b.bottom - b.top, breaks: hasBreaks(b.node) } : null)
  }

  /** Where something dropped at this height goes: between two blocks. */
  const spot = (e: { clientY: number }) => {
    const y = yOf(e), list = blocks()
    const after = list.filter((b) => y > (b.top + b.bottom) / 2).pop()
    if (after) return { pos: after.pos + after.node.nodeSize, y: after.bottom + 1 }
    return { pos: 0, y: (list[0]?.top ?? 0) - 3 }
  }

  /** Blocks are picked up by the grip left of them; footage blocks also by any part that isn't a control. */
  const grabbed = (e: React.MouseEvent) => {
    if (e.button !== 0) return undefined
    const t = e.target as HTMLElement
    const inGutter = t.closest('.blk-handle') || e.clientX < editor.view.dom.getBoundingClientRect().left
    const onCue = t.closest('.cue') && !t.closest('button, select, .cue-time')
    return inGutter || onCue ? blockAt(yOf(e)) : undefined
  }

  // Pointer events rather than browser drag-and-drop, which some browsers cancel when the page changes as a drag starts
  const onPointerDown = (e: React.PointerEvent) => {
    const b = grabbed(e)
    if (!b) return
    stop.current?.()
    const x0 = e.clientX, y0 = e.clientY, id = e.pointerId
    let raf = 0
    const scroll = () => {
      const d = drag.current, el = box.current
      if (!d || !el) return
      const r = el.getBoundingClientRect(), edge = 40
      const by = d.y < r.top + edge ? d.y - r.top - edge : d.y > r.bottom - edge ? d.y - r.bottom + edge : 0
      if (by) { el.scrollTop += Math.max(-14, Math.min(14, by / 3)); setDrop(spot({ clientY: d.y })) }
      raf = requestAnimationFrame(scroll)
    }
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return
      if (!drag.current) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return
        const r = b.dom.getBoundingClientRect(), ghost = document.createElement('div')
        ghost.className = 'blk-ghost doc blocks'
        ghost.style.width = `${r.width}px`
        const inner = document.createElement('div')
        inner.className = 'tiptap'
        inner.append(b.dom.cloneNode(true))
        const pick = inner.querySelector('select') // a copied menu forgets its choice
        if (pick) pick.value = b.dom.querySelector('select')?.value ?? ''
        ghost.append(inner)
        document.body.append(ghost)
        document.body.classList.add('blk-dragging')
        drag.current = { pos: b.pos, node: b.node, ghost, dx: x0 - r.left, dy: y0 - r.top, x: 0, y: 0 }
        raf = requestAnimationFrame(scroll)
      }
      const d = drag.current
      d.x = ev.clientX; d.y = ev.clientY
      d.ghost.style.transform = `translate(${d.x - d.dx}px, ${d.y - d.dy}px)`
      setDrop(spot(ev))
    }
    const end = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', end)
      window.removeEventListener('keydown', key, true)
      cancelAnimationFrame(raf)
      drag.current?.ghost.remove()
      document.body.classList.remove('blk-dragging')
      drag.current = null; stop.current = null
      setDrop(null)
    }
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return
      const d = drag.current, to = d && spot(ev).pos
      const r = box.current?.getBoundingClientRect()
      const inside = r && ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top - 20 && ev.clientY <= r.bottom + 20
      end()
      if (!d || to === null || !inside) return
      const last = d.pos + d.node.nodeSize
      if (to >= d.pos && to <= last) return
      sync.current?.beforeMove()
      const { tr } = editor.state
      tr.delete(d.pos, last).insert(to > d.pos ? to - d.node.nodeSize : to, d.node)
      editor.view.dispatch(tr)
      sync.current?.flush()
    }
    const key = (ev: KeyboardEvent) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); end() } }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', end)
    window.addEventListener('keydown', key, true)
    stop.current = end
  }

  const isFootage = (e: React.DragEvent) => e.dataTransfer.types.includes(DND_CLIP) || e.dataTransfer.types.includes(DND_REF)
  const onDrop = (e: React.DragEvent) => {
    if (!isFootage(e)) return
    e.preventDefault(); e.stopPropagation(); setDrop(null)
    const { pos } = spot(e)
    const ref = e.dataTransfer.getData(DND_REF)
    let p: ClipDrag
    if (ref) {
      const r: Ref & { in: number; out: number } = JSON.parse(ref)
      if (!canTimeline(r)) return // YouTube can't play on the timeline
      let clipId = ''
      tl.update((d) => { const x = ensureRefClip(d, r); clipId = x.clipId; return x.data })
      p = { clipId, in: r.in, out: r.out }
    } else p = JSON.parse(e.dataTransfer.getData(DND_CLIP))
    const clip = tl.get().data.clips.find((c) => c.id === p.clipId)
    if (clip) sync.current?.insertBlock(pos, clip, { in: p.in, out: p.out })
  }

  const node = hover && editor.state.doc.nodeAt(hover.pos)

  return (
    <div className={`doc blocks ${drop ? 'dropping' : ''}`} ref={box} onMouseMove={onMove}
      onPointerDownCapture={onPointerDown} onMouseDownCapture={(e) => { if (grabbed(e)) { e.preventDefault(); e.stopPropagation() } }}
      onMouseLeave={() => setHover(null)}
      onDragOverCapture={(e) => { if (!isFootage(e)) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; setDrop(spot(e)) }}
      onDragLeave={(e) => { if (!box.current!.contains(e.relatedTarget as globalThis.Node | null)) setDrop(null) }}
      onDropCapture={onDrop}>
      {children}
      {drop && <div className="blk-drop" style={{ top: drop.y }} />}
      {hover && node && (
        <>
          <div className="blk-ui blk-handle" style={{ top: hover.top, height: hover.height }} title="Drag to move this block (Alt+↑ / Alt+↓)" />
          <div className="blk-ui blk-act" style={{ top: hover.top }}>
            {hover.breaks && <button title="Split into one block per line" onClick={() => splitLines(editor, hover.pos)}>Split lines</button>}
            {node.textContent && <button title="Comment on this block" onClick={() => {
              const end = hover.pos + node.nodeSize
              editor.view.dispatch(editor.state.tr.setSelection(TextSelection.between(editor.state.doc.resolve(hover.pos + 1), editor.state.doc.resolve(end - 1))))
              onComment()
            }}>💬</button>}
            <button title="Delete this block" onClick={() => {
              editor.view.dispatch(editor.state.tr.delete(hover.pos, hover.pos + node.nodeSize))
              editor.view.focus()
            }}>✕</button>
          </div>
        </>
      )}
    </div>
  )
}
