import { useEffect, useMemo, useRef, useState } from 'react'
import { EditorContent, useEditor, useEditorState } from '@tiptap/react'
import type { Node as PMNode } from '@tiptap/pm/model'
import StarterKit from '@tiptap/starter-kit'
import Highlight from '@tiptap/extension-highlight'
import { CommentMark } from './lib/commentMark'
import { createCueSync, footageBlocks, type CueSync } from './lib/cueSync'
import { Footage } from './lib/footageNode'
import { scanLinks } from './lib/links'
import { store } from './lib/store'
import type { Comment, Script } from './lib/types'
import { useApp } from './state/AppContext'
import { useTimeline } from './timeline/store'
import { afterCurrentBlock, BlockKeys, ScriptBlocks } from './ScriptBlocks'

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
  useTimeline(script.id)
  const sync = useRef<CueSync | null>(null)
  const [moved, setMoved] = useState(false) // blocks were moved and the timeline hasn't followed yet
  const [unlinked, setUnlinked] = useState(0) // timeline clips that have no block in the script
  const [saving, setSaving] = useState<'saved' | 'saving' | 'error'>('saved')
  const [conflict, setConflict] = useState<Script | null>(null) // changed elsewhere while there are unsaved edits here
  const version = useRef(script.updated_at) // version of the script this editor is based on
  const dirty = useRef(false)
  const busy = useRef(false)
  const saveTimer = useRef<number | undefined>(undefined)
  const scriptRef = useRef(script)
  scriptRef.current = script

  const editor = useEditor(
    {
      extensions: [StarterKit.configure({ dropcursor: { color: '#7c8cff', width: 2 } }), Highlight, CommentMark, Footage, BlockKeys.configure({ beforeMove: () => sync.current?.beforeMove() })],
      content: script.html,
      editorProps: {
        handleKeyDown: (_view, e) => e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !!sync.current?.convertTyped(true),
        handleClick: (_view, _pos, event) => {
          const el = (event.target as HTMLElement).closest('[data-comment-id]')
          setActive(el ? el.getAttribute('data-comment-id') : null)
          return false
        },
      },
      onUpdate: ({ editor }) => {
        setSaving('saving')
        window.clearTimeout(saveTimer.current)
        dirty.current = true
        saveTimer.current = window.setTimeout(() => saveRef.current(editor.getHTML()), 800)
      },
    },
    [script.id],
  )

  // Footage blocks and timeline clips follow each other
  useEffect(() => {
    if (!editor) return
    const s = createCueSync(editor, script.id, setUnlinked, setMoved)
    sync.current = s
    return () => { s.destroy(); sync.current = null }
  }, [editor, script.id])

  const save = async (html: string) => {
    if (busy.current) { saveTimer.current = window.setTimeout(() => saveRef.current(editor?.getHTML() ?? html), 300); return }
    busy.current = true
    try {
      const v = await store.saveHtml(script.id, html, version.current)
      if (v) {
        version.current = v
        dirty.current = !!editor && !editor.isDestroyed && editor.getHTML() !== html
        onSaved({ ...scriptRef.current, html, updated_at: v })
        if (!dirty.current) setSaving('saved')
      } else {
        const s = await store.getScript(script.id)
        setSaving('error')
        if (s) setConflict(s)
      }
    } catch {
      setSaving('error')
    } finally {
      busy.current = false
    }
  }
  const saveRef = useRef(save)
  saveRef.current = save

  /** Save pending edits now (before switching or copying a version). False if they could not be saved. */
  const flush = async () => {
    sync.current?.flush() // script <-> timeline sync that is still waiting
    for (let i = 0; i < 5; i++) {
      while (busy.current) await new Promise((r) => setTimeout(r, 50))
      if (!dirty.current || !editor) return true
      window.clearTimeout(saveTimer.current)
      await saveRef.current(editor.getHTML())
    }
    return !dirty.current
  }

  /** Show a version that was saved elsewhere (Claude or another tab). */
  const loadRemote = (s: Script) => {
    if (!editor) return
    window.clearTimeout(saveTimer.current)
    const { from, to } = editor.state.selection
    editor.commands.setContent(s.html, { emitUpdate: false })
    const end = editor.state.doc.content.size
    editor.commands.setTextSelection({ from: Math.min(from, end), to: Math.min(to, end) })
    version.current = s.updated_at
    dirty.current = false
    setConflict(null)
    setSaving('saved')
    onSaved({ ...scriptRef.current, html: s.html, updated_at: s.updated_at })
    sync.current?.load()
  }
  const keepMine = () => {
    if (!conflict || !editor) return
    version.current = conflict.updated_at
    setConflict(null)
    setSaving('saving')
    saveRef.current(editor.getHTML())
  }

  // Pick up changes made outside this editor every few seconds
  const pull = async () => {
    if (document.hidden || busy.current || conflict) return
    try {
      const [s, cs] = await Promise.all([store.getScript(script.id), store.listComments(script.id)])
      setComments((old) => (JSON.stringify(old) === JSON.stringify(cs) ? old : cs))
      if (!s || busy.current || new Date(s.updated_at).getTime() <= new Date(version.current).getTime()) return
      if (dirty.current) setConflict(s); else loadRemote(s)
    } catch { /* offline: try again on the next tick */ }
  }
  const pullRef = useRef(pull)
  pullRef.current = pull
  useEffect(() => {
    const t = window.setInterval(() => pullRef.current(), 4000)
    const on = () => { pullRef.current() }
    window.addEventListener('focus', on)
    return () => { window.clearInterval(t); window.removeEventListener('focus', on) }
  }, [script.id])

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
    const cue = footageBlocks(editor.state.doc).find((b) => from > b.pos && to < b.pos + b.node.nodeSize)
    setPendingQuote((cue?.node.attrs.name ? `${cue.node.attrs.name} ` : '') + editor.state.doc.textBetween(from, to, ' '))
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
      flush,
      getHtml: () => editor.getHTML(),
      scanLinks: async () => { await flush(); return { doc: editor.state.doc, items: scanLinks(editor.state.doc) } },
      placeLinks: (doc, clips, places) => !!sync.current?.place(doc, clips, places),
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
          {b('+ Timestamp', () => sync.current?.insertBlock(afterCurrentBlock(editor)), false)}
          <span className="spacer" />
          <button className="primary" disabled={!hasSelection} onMouseDown={(e) => { e.preventDefault(); startComment() }}>💬 Comment</button>
          <button className={showComments ? 'on' : ''} title="Show/hide comments" onClick={toggleComments}>
            💬 {comments.filter((c) => !c.resolved).length}
          </button>
          <span className={`save ${saving}`}>{saving === 'saving' ? 'Saving…' : saving === 'error' ? 'Save failed' : 'Saved'}</span>
        </div>
        {conflict && (
          <div className="err bar conflict">
            <span>This script was changed somewhere else while you were typing.</span>
            <button onClick={() => loadRemote(conflict)}>Load the new version</button>
            <button onClick={keepMine}>Keep mine</button>
          </div>
        )}
        {unlinked > 0 && (
          <div className="bar unlinked">
            <span>{unlinked === 1 ? '1 timeline clip has' : `${unlinked} timeline clips have`} no timestamp in this script.</span>
            <button onClick={() => sync.current?.addUnlinked()}>Add to script</button>
            <button onClick={() => sync.current?.removeUnlinked()}>Remove from timeline</button>
          </div>
        )}
        <ScriptBlocks editor={editor} sync={sync} onComment={startComment}><EditorContent editor={editor} /></ScriptBlocks>
        {moved && (
          <div className="save-order" role="status">
            <span>Blocks moved</span>
            <button className="primary" onClick={() => sync.current?.saveOrder()} title="Put the timeline in the same order as the script">Save to timeline</button>
          </div>
        )}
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
        <div key={r.id} className="reply"><p>{r.author && <strong>{r.author}: </strong>}{r.body}</p><time>{new Date(r.created_at).toLocaleString()}</time></div>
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
