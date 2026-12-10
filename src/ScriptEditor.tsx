import { useEffect, useMemo, useRef, useState } from 'react'
import { EditorContent, useEditor, useEditorState } from '@tiptap/react'
import type { Node as PMNode } from '@tiptap/pm/model'
import StarterKit from '@tiptap/starter-kit'
import Highlight from '@tiptap/extension-highlight'
import { CommentMark } from './lib/commentMark'
import { store } from './lib/store'
import type { Comment, Script } from './lib/types'
import { useApp } from './state/AppContext'

const now = () => new Date().toISOString()

/** Find `quote` in the doc (whitespace-insensitive, may span bold/italic runs) and return its range. */
function findQuote(doc: PMNode, quote: string): { from: number; to: number } | null {
  let text = ''
  const pos: number[] = []
  doc.descendants((node, p) => {
    if (node.isText && node.text) for (let i = 0; i < node.text.length; i++) { text += node.text[i]; pos.push(p + i) }
    else if (node.isBlock && text) { text += ' '; pos.push(-1) }
  })
  const esc = quote.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
  const m = esc && new RegExp(esc).exec(text)
  if (!m) return null
  const from = pos[m.index], to = pos[m.index + m[0].length - 1] + 1
  return from >= 0 && to > from ? { from, to } : null
}

export function ScriptEditor({ script, onSaved }: { script: Script; onSaved: (s: Script) => void }) {
  const [comments, setComments] = useState<Comment[]>([])
  const [active, setActive] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [pendingQuote, setPendingQuote] = useState<string | null>(null)
  const [showResolved, setShowResolved] = useState(false)
  const [showComments, setShowComments] = useState(() => localStorage.getItem('draftmaker:comments') !== 'hidden')
  const toggleComments = () => setShowComments((v) => { localStorage.setItem('draftmaker:comments', v ? 'hidden' : 'shown'); return !v })
  const { scriptApi } = useApp()
  const [saving, setSaving] = useState<'saved' | 'saving' | 'error'>('saved')
  const saveTimer = useRef<number | undefined>(undefined)
  const scriptRef = useRef(script)
  scriptRef.current = script

  const editor = useEditor(
    {
      extensions: [StarterKit, Highlight, CommentMark],
      content: script.html,
      editorProps: {
        handleClick: (_view, _pos, event) => {
          const el = (event.target as HTMLElement).closest('[data-comment-id]')
          setActive(el ? el.getAttribute('data-comment-id') : null)
          return false
        },
      },
      onUpdate: ({ editor }) => {
        setSaving('saving')
        window.clearTimeout(saveTimer.current)
        saveTimer.current = window.setTimeout(async () => {
          const next = { ...scriptRef.current, html: editor.getHTML(), updated_at: now() }
          try {
            await store.saveScript(next)
            onSaved(next)
            setSaving('saved')
          } catch {
            setSaving('error')
          }
        }, 800)
      },
    },
    [script.id],
  )

  useEffect(() => {
    store.listComments(script.id).then(setComments)
    setActive(null)
    setPendingQuote(null)
  }, [script.id])

  const hasSelection = useEditorState({
    editor,
    selector: ({ editor }) => !!editor && !editor.state.selection.empty,
  })

  const startComment = () => {
    if (!editor) return
    setShowComments(true)
    const { from, to } = editor.state.selection
    setPendingQuote(editor.state.doc.textBetween(from, to, ' '))
    setDraft('')
  }

  const addComment = async () => {
    if (!editor || !draft.trim() || pendingQuote === null) return
    const id = crypto.randomUUID()
    const c: Comment = { id, script_id: script.id, quote: pendingQuote, body: draft.trim(), resolved: false, replies: [], created_at: now() }
    await store.saveComment(c) // save comment before the mark, so the mark never points at nothing
    editor.chain().focus().setMark('comment', { commentId: id }).run()
    setComments((cs) => [...cs, c])
    setPendingQuote(null)
    setDraft('')
    setActive(id)
  }

  const update = async (c: Comment) => {
    await store.saveComment(c)
    setComments((cs) => cs.map((x) => (x.id === c.id ? c : x)))
  }

  const removeMark = (id: string) => {
    if (!editor) return
    const { tr, doc, schema } = editor.state
    doc.descendants((node, pos) => {
      node.marks.forEach((m) => {
        if (m.type.name === 'comment' && m.attrs.commentId === id)
          tr.removeMark(pos, pos + node.nodeSize, schema.marks.comment)
      })
    })
    editor.view.dispatch(tr)
  }

  const deleteComment = async (id: string) => {
    await store.deleteComment(id)
    removeMark(id)
    setComments((cs) => cs.filter((x) => x.id !== id))
  }

  // Expose the script to other panels (AI chat etc.)
  useEffect(() => {
    if (!editor) return
    scriptApi.current = {
      getText: () => editor.getText(),
      addComment: async (quote, body, author) => {
        const r = findQuote(editor.state.doc, quote)
        if (!r) return false
        const id = crypto.randomUUID()
        const c: Comment = { id, script_id: script.id, quote: editor.state.doc.textBetween(r.from, r.to, ' '), body, author, resolved: false, replies: [], created_at: now() }
        await store.saveComment(c)
        editor.chain().setTextSelection(r).setMark('comment', { commentId: id }).run()
        setComments((cs) => [...cs, c])
        setShowComments(true)
        setActive(id)
        return true
      },
    }
    return () => { scriptApi.current = null }
  }, [editor, script.id])

  // Highlight the active comment's range in the doc
  useEffect(() => {
    const root = editor?.view.dom
    if (!root) return
    root.querySelectorAll('.comment-mark').forEach((el) => {
      const id = el.getAttribute('data-comment-id')
      const c = comments.find((x) => x.id === id)
      el.classList.toggle('active', id === active)
      el.classList.toggle('resolved', !!c?.resolved)
    })
  })

  const visible = useMemo(() => comments.filter((c) => showResolved || !c.resolved), [comments, showResolved])

  if (!editor) return null
  const b = (label: string, cmd: () => void, on: boolean) => (
    <button className={on ? 'on' : ''} onMouseDown={(e) => { e.preventDefault(); cmd() }}>{label}</button>
  )

  return (
    <div className="script-wrap">
      <div className="doc-col">
        <div className="toolbar">
          {b('B', () => editor.chain().focus().toggleBold().run(), editor.isActive('bold'))}
          {b('I', () => editor.chain().focus().toggleItalic().run(), editor.isActive('italic'))}
          {b('U', () => editor.chain().focus().toggleUnderline().run(), editor.isActive('underline'))}
          {b('H1', () => editor.chain().focus().toggleHeading({ level: 1 }).run(), editor.isActive('heading', { level: 1 }))}
          {b('H2', () => editor.chain().focus().toggleHeading({ level: 2 }).run(), editor.isActive('heading', { level: 2 }))}
          {b('• List', () => editor.chain().focus().toggleBulletList().run(), editor.isActive('bulletList'))}
          {b('Mark', () => editor.chain().focus().toggleHighlight().run(), editor.isActive('highlight'))}
          {b('↶', () => editor.chain().focus().undo().run(), false)}
          {b('↷', () => editor.chain().focus().redo().run(), false)}
          <span className="spacer" />
          <button className="primary" disabled={!hasSelection} onMouseDown={(e) => { e.preventDefault(); startComment() }}>💬 Comment</button>
          <button className={showComments ? 'on' : ''} title="Show/hide comments" onClick={toggleComments}>
            💬 {comments.filter((c) => !c.resolved).length}
          </button>
          <span className={`save ${saving}`}>{saving === 'saving' ? 'Saving…' : saving === 'error' ? 'Save failed' : 'Saved'}</span>
        </div>
        <EditorContent editor={editor} className="doc" />
      </div>

      {showComments && <aside className="comments">
        <div className="comments-head">
          <strong>Comments</strong>
          <label><input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} /> resolved</label>
        </div>
        {pendingQuote !== null && (
          <div className="card new">
            <blockquote>{pendingQuote}</blockquote>
            <textarea autoFocus placeholder="Add a comment…" value={draft} onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) addComment() }} />
            <div className="row">
              <button onClick={() => setPendingQuote(null)}>Cancel</button>
              <button className="primary" onClick={addComment} disabled={!draft.trim()}>Comment</button>
            </div>
          </div>
        )}
        {visible.length === 0 && pendingQuote === null && <p className="muted">Select text in the script and click 💬 Comment.</p>}
        {visible.map((c) => (
          <CommentCard key={c.id} c={c} active={c.id === active} onFocus={() => {
            setActive(c.id)
            editor.view.dom.querySelector(`[data-comment-id="${c.id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
          }} onUpdate={update} onDelete={() => deleteComment(c.id)} />
        ))}
      </aside>}
    </div>
  )
}

function CommentCard({ c, active, onFocus, onUpdate, onDelete }: {
  c: Comment; active: boolean; onFocus: () => void; onUpdate: (c: Comment) => void; onDelete: () => void
}) {
  const [reply, setReply] = useState('')
  const sendReply = () => {
    if (!reply.trim()) return
    onUpdate({ ...c, replies: [...c.replies, { id: crypto.randomUUID(), body: reply.trim(), created_at: now() }] })
    setReply('')
  }
  return (
    <div className={`card ${active ? 'active' : ''} ${c.resolved ? 'resolved' : ''}`} onClick={onFocus}>
      <blockquote>{c.quote}</blockquote>
      <p>{c.author && <strong>{c.author}: </strong>}{c.body}</p>
      <time>{new Date(c.created_at).toLocaleString()}</time>
      {c.replies.map((r) => (
        <div key={r.id} className="reply"><p>{r.body}</p><time>{new Date(r.created_at).toLocaleString()}</time></div>
      ))}
      {active && (
        <>
          <input placeholder="Reply…" value={reply} onChange={(e) => setReply(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && sendReply()} />
          <div className="row">
            <button onClick={(e) => { e.stopPropagation(); onDelete() }}>Delete</button>
            <button onClick={(e) => { e.stopPropagation(); onUpdate({ ...c, resolved: !c.resolved }) }}>{c.resolved ? 'Reopen' : 'Resolve'}</button>
          </div>
        </>
      )}
    </div>
  )
}
