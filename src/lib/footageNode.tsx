import { mergeAttributes, Node, NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { tl, useTimelineData } from '../timeline/store'
import { CUE_ICON, clipByName, matchCue, parseRange } from './cues'

const fullText = (el: HTMLElement) => (el.textContent ?? '').replace(/\s+/g, ' ').trim()
const nameOf = (el: HTMLElement) => matchCue(fullText(el))?.name ?? el.getAttribute('data-name') ?? ''

/** Copy of the element holding only its time text, with comment anchors inside it kept. */
function timeOnly(el: HTMLElement): HTMLElement {
  const copy = el.cloneNode(true) as HTMLElement
  const raw = copy.textContent ?? '', m = matchCue(raw)
  const lead = `${CUE_ICON} ${el.getAttribute('data-name') ?? ''}`
  let cut = m ? raw.trimEnd().length - m.time.length : raw.startsWith(lead) ? lead.length : raw.startsWith(CUE_ICON) ? CUE_ICON.length : 0
  const walk = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT)
  while (cut > 0 && walk.nextNode()) {
    const t = walk.currentNode as Text, n = Math.min(cut, t.data.length)
    t.data = t.data.slice(n); cut -= n
  }
  return copy
}

/** A stretch of footage (file + in/out times) as a block in the script. Its text is the time range. */
export const Footage = Node.create({
  name: 'footage',
  group: 'block',
  content: 'text*',
  marks: 'comment',
  isolating: true,
  selectable: true,
  addAttributes() {
    return {
      cueId: { default: null, parseHTML: (el) => el.getAttribute('data-footage') || null, renderHTML: (a) => ({ 'data-footage': a.cueId ?? '' }) },
      // A changed file name in the text wins over the stored clip
      clipId: {
        default: null,
        parseHTML: (el) => (nameOf(el) === (el.getAttribute('data-name') ?? '') ? el.getAttribute('data-clip') : null),
        renderHTML: (a) => (a.clipId ? { 'data-clip': a.clipId } : {}),
      },
      name: { default: '', parseHTML: nameOf, renderHTML: (a) => ({ 'data-name': a.name }) },
    }
  },
  parseHTML() {
    return [{
      tag: 'p', priority: 100,
      getAttrs: (el) => (el.hasAttribute('data-footage') || matchCue(fullText(el)) ? null : false),
      contentElement: (el) => timeOnly(el as HTMLElement),
    }]
  },
  renderHTML({ node, HTMLAttributes }) {
    const name = node.attrs.name ? `${node.attrs.name} ` : ''
    return ['p', mergeAttributes(HTMLAttributes), `${CUE_ICON} ${name}`, ['span', { 'data-time': '' }, 0]]
  },
  renderText: () => '', // not narration
  addNodeView() { return ReactNodeViewRenderer(FootageView) },
  addKeyboardShortcuts() {
    const inside = () => {
      const { $from, empty } = this.editor.state.selection
      return $from.parent.type.name === 'footage' ? { $from, empty } : null
    }
    return {
      Enter: () => {
        const s = inside()
        if (!s) return false
        const after = s.$from.after()
        return this.editor.chain().insertContentAt(after, { type: 'paragraph' }).setTextSelection(after + 1).run()
      },
      Backspace: () => {
        const s = inside()
        if (!s || !s.empty || s.$from.parentOffset > 0) return false
        const { tr } = this.editor.state, pos = s.$from.before()
        if (s.$from.parent.content.size) tr.setSelection(NodeSelection.create(tr.doc, pos))
        else { tr.delete(pos, pos + 2); tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(pos, tr.doc.content.size)), -1)) }
        this.editor.view.dispatch(tr)
        return true
      },
    }
  },
})

function FootageView({ node, updateAttributes, selected }: NodeViewProps) {
  const data = useTimelineData()
  const { clipId, name, cueId } = node.attrs
  const clip = data.clips.find((c) => c.id === clipId) ?? clipByName(data.clips, name)
  const range = parseRange(node.textContent)
  const placed = data.video.find((v) => v.id === cueId)
  const warn = !clip ? (name ? 'Not in Footage' : 'Pick a clip')
    : !range ? 'Type times like 0:30 – 0:43'
    : clip.duration && range.in >= clip.duration ? 'Past the end of the clip' : ''
  const play = () => { if (placed) { tl.setPlayhead(placed.start); tl.setPlaying(true) } }
  return (
    <NodeViewWrapper className={`cue ${selected ? 'sel' : ''} ${warn ? 'warn' : ''}`}>
      <span className="cue-ui" contentEditable={false}>
        <button className="cue-play" disabled={!placed} title="Play from here on the timeline" onClick={play}>▶</button>
        {clip?.thumb && <img src={clip.thumb} referrerPolicy="no-referrer" alt="" draggable={false} />}
        <select value={clip?.id ?? ''} title={clip?.name ?? name} onChange={(e) => {
          const c = data.clips.find((x) => x.id === e.target.value)
          if (c) updateAttributes({ clipId: c.id, name: c.name })
        }}>
          {!clip && <option value="">{name || 'Pick a clip…'}</option>}
          {data.clips.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </span>
      <NodeViewContent<'span'> as="span" className="cue-time" data-empty={node.content.size === 0 || undefined} />
      <span className="cue-ui muted small" contentEditable={false}>{warn || `${+(range!.out - range!.in).toFixed(1)}s`}</span>
    </NodeViewWrapper>
  )
}
