import { ScriptEditor } from '../ScriptEditor'
import { useApp } from '../state/AppContext'
import { rootId, store, versionNo } from '../lib/store'

export function ScriptPanel() {
  const { current, setCurrent, onScriptSaved, openUpload, versions, openVersion, saveAsVersion } = useApp()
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
          <button key={v.id} role="tab" aria-selected={v.id === current.id} className={v.id === current.id ? 'on' : ''}
            onClick={() => { if (v.id !== current.id) openVersion(v.id) }}>Version {versionNo(v)}</button>
        ))}
        <button className="save-as" onClick={saveAsVersion}
          title={`Copy version ${versionNo(current)} with its comments and timeline. Version ${versionNo(current)} stays as it is.`}>
          Save as version {next}
        </button>
      </div>
      <input className="title" value={current.title} onChange={(e) => rename(e.target.value)} />
      <ScriptEditor key={current.id} script={current} onSaved={onScriptSaved} />
    </div>
  )
}
