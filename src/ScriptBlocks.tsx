import { useEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import { Extension } from '@tiptap/react'
import { NodeSelection, TextSelection, type Transaction } from '@tiptap/pm/state'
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

export const BlockKeys = Extension.create({
  name: 'blockKeys',
  addKeyboardShortcuts() {
    const move = (dir: -1 | 1) => () => { const b = currentBlock(this.editor); return !!b && moveBlock(this.editor, b.pos, dir) }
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

/** Block handles (drag, comment, delete) beside the block under the mouse, and dropping footage between blocks. */
export function ScriptBlocks({ editor, sync, onComment, children }: {
  editor: Editor; sync: { current: CueSync | null }; onComment: () => void; children: React.ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState<Hover | null>(null)
  const [drop, setDrop] = useState<{ pos: number; y: number } | null>(null)

  // Positions go stale when the text changes
  useEffect(() => {
    const clear = ({ transaction }: { transaction: Transaction }) => { if (transaction.docChanged) setHover(null) }
    editor.on('transaction', clear)
    return () => { editor.off('transaction', clear) }
  }, [editor])

  const blocks = () => {
    const el = box.current!, off = el.scrollTop - el.getBoundingClientRect().top
    const out: { pos: number; node: PMNode; top: number; bottom: number }[] = []
    editor.state.doc.forEach((node, pos) => {
      const dom = editor.view.nodeDOM(pos)
      if (!(dom instanceof HTMLElement)) return
      const r = dom.getBoundingClientRect()
      out.push({ pos, node, top: r.top + off, bottom: r.bottom + off })
    })
    return out
  }
  const yOf = (e: React.MouseEvent) => e.clientY - box.current!.getBoundingClientRect().top + box.current!.scrollTop

  const onMove = (e: React.MouseEvent) => {
    if (e.buttons || (e.target as HTMLElement).closest('.blk-ui')) return
    const y = yOf(e)
    const b = blocks().find((x) => y >= x.top - 3 && y <= x.bottom + 3)
    if (b?.pos === hover?.pos && b?.top === hover?.top) return
    setHover(b ? { pos: b.pos, top: b.top, height: b.bottom - b.top, breaks: hasBreaks(b.node) } : null)
  }

  const isFootage = (e: React.DragEvent) => e.dataTransfer.types.includes(DND_CLIP) || e.dataTransfer.types.includes(DND_REF)
  const spot = (e: React.DragEvent) => {
    const y = yOf(e), list = blocks()
    const after = list.filter((b) => y > (b.top + b.bottom) / 2).pop()
    if (after) return { pos: after.pos + after.node.nodeSize, y: after.bottom + 2 }
    return { pos: 0, y: (list[0]?.top ?? 0) - 3 }
  }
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
  const select = (pos: number) => editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)))

  return (
    <div className={`doc blocks ${drop ? 'dropping' : ''}`} ref={box} onMouseMove={onMove} onMouseLeave={() => setHover(null)}
      onDragOverCapture={(e) => { if (!isFootage(e)) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; setDrop(spot(e)) }}
      onDragLeave={(e) => { if (!box.current!.contains(e.relatedTarget as globalThis.Node | null)) setDrop(null) }}
      onDropCapture={onDrop}>
      {children}
      {drop && <div className="blk-drop" style={{ top: drop.y }} />}
      {hover && node && (
        <>
          <div className="blk-ui blk-handle" style={{ top: hover.top, height: hover.height }} draggable title="Drag to move this block (Alt+↑ / Alt+↓)"
            onClick={() => { select(hover.pos); editor.view.focus() }}
            onDragStart={(e) => {
              select(hover.pos)
              const { view } = editor, slice = view.state.selection.content()
              const { dom, text } = view.serializeForClipboard(slice)
              e.dataTransfer.clearData()
              e.dataTransfer.setData('text/html', dom.innerHTML)
              e.dataTransfer.setData('text/plain', text)
              e.dataTransfer.effectAllowed = 'copyMove'
              const el = view.nodeDOM(hover.pos)
              if (el instanceof HTMLElement) e.dataTransfer.setDragImage(el, 0, 0)
              view.dragging = { slice, move: true }
            }}
            onDragEnd={() => { editor.view.dragging = null; setHover(null) }}>⠿</div>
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
