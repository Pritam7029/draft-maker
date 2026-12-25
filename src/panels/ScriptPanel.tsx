import { ScriptEditor } from '../ScriptEditor'
import { useApp } from '../state/AppContext'
import { store } from '../lib/store'

export function ScriptPanel() {
  const { current, setCurrent, onScriptSaved, openUpload } = useApp()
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
    setCurrent(s); onScriptSaved(s); await store.patchScript(s.id, { title })
  }
  return (
    <div className="panel-body col">
      <input className="title" value={current.title} onChange={(e) => rename(e.target.value)} />
      <ScriptEditor key={current.id} script={current} onSaved={onScriptSaved} />
    </div>
  )
}
