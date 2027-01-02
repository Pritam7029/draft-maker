import { useState } from 'react'
import { ScriptEditor } from '../ScriptEditor'
import { useApp } from '../state/AppContext'
import { rootId, store, versionLabel, versionNo } from '../lib/store'
import type { Script } from '../lib/types'

export function ScriptPanel() {
  const { current, setCurrent, onScriptSaved, openUpload, versions, openVersion, saveAsVersion, newBlankVersion, renameVersion } = useApp()
  if (!current)
    return (
      <div className="panel-body">
        <div className="empty" onClick={openUpload}>
          <p>Drop a script here or click to upload</p>
          <p className="muted">DOCX, PDF or TXT</p>
        </div>
      </div>
    )
  const rename = async (title: string) => {
    const s = { ...current, title }
    setCurrent(s); onScriptSaved(s); await store.patchScript(rootId(s), { title })
  }
  const next = Math.max(...versions.map(versionNo), 1) + 1
  return (
    <div className="panel-body col">
      <div className="versions" role="tablist" aria-label="Script versions">
        {versions.map((v) => (
          <VersionTab key={v.id} v={v} open={v.id === current.id} onOpen={() => openVersion(v.id)} onRename={(name) => renameVersion(v.id, name)} />
        ))}
        <span className="spacer" />
        <button className="save-as" onClick={newBlankVersion}
          title="Start an empty script in this project, with its own comments and timeline. The footage list comes along.">
          New blank version
        </button>
        <button className="save-as" onClick={saveAsVersion}
          title={`Copy "${versionLabel(current)}" with its comments and timeline. The original stays as it is.`}>
          Save as version {next}
        </button>
      </div>
      <input className="title" value={current.title} onChange={(e) => rename(e.target.value)} />
      <ScriptEditor key={current.id} script={current} onSaved={onScriptSaved} />
    </div>
  )
}

/** A version's tab. Double-click it, or click the pencil on the open one, to rename it. */
function VersionTab({ v, open, onOpen, onRename }: { v: Script; open: boolean; onOpen: () => void; onRename: (name: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const label = versionLabel(v)
  if (draft !== null) {
    const finish = () => { setDraft(null); if (draft.trim() !== label) onRename(draft) }
    return (
      <input className="version-name" aria-label="Version name" autoFocus maxLength={60} placeholder={`Version ${versionNo(v)}`}
        value={draft} style={{ width: `${Math.min(Math.max(draft.length, 8), 30) + 3}ch` }}
        onFocus={(e) => e.target.select()} onChange={(e) => setDraft(e.target.value)} onBlur={finish}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setDraft(null) }} />
    )
  }
  return (
    <span className={'version-tab' + (open ? ' on' : '')}>
      <button role="tab" aria-selected={open} title={open ? `${label} (double-click to rename)` : label}
        onClick={() => { if (!open) onOpen() }} onDoubleClick={() => setDraft(label)}>{label}</button>
      {open && <button className="version-edit" aria-label={`Rename ${label}`} title="Rename this version" onClick={() => setDraft(label)}>✎</button>}
    </span>
  )
}
