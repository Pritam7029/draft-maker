import { useEffect, useState } from 'react'
import { DockviewReact, themeAbyss, type DockviewApi, type DockviewReadyEvent, type IDockviewPanelProps } from 'dockview-react'
import 'dockview-react/dist/styles/dockview.css'
import { PANELS } from './panels/registry'

const KEY = 'draftmaker:layout:v2'

const components = Object.fromEntries(
  Object.entries(PANELS).map(([id, p]) => [id, (_: IDockviewPanelProps) => <p.component />]),
)

function defaultLayout(api: DockviewApi) {
  api.clear()
  api.addPanel({ id: 'script', component: 'script', title: PANELS.script.title })
  api.addPanel({ id: 'footage', component: 'footage', title: PANELS.footage.title, position: { referencePanel: 'script', direction: 'right' } })
  api.addPanel({ id: 'refs', component: 'refs', title: PANELS.refs.title, position: { referencePanel: 'footage', direction: 'right' } })
  api.addPanel({ id: 'timeline', component: 'timeline', title: PANELS.timeline.title, position: { direction: 'below' } })
  api.addPanel({ id: 'player', component: 'player', title: PANELS.player.title, position: { referencePanel: 'footage', direction: 'below' } })
  try {
    api.getPanel('script')?.group.api.setSize({ width: Math.round(window.innerWidth * 0.45) })
    api.getPanel('refs')?.group.api.setSize({ width: 380 })
    api.getPanel('timeline')?.group.api.setSize({ height: Math.round(window.innerHeight * 0.32) })
  } catch { /* sizing is best-effort */ }
}

/** Ensure any newly-registered panel appears in older saved layouts. */
function addMissing(api: DockviewApi) {
  for (const [id, p] of Object.entries(PANELS))
    if (!api.getPanel(id)) api.addPanel({ id, component: id, title: p.title, floating: true })
}

export function DockLayout({ onApi }: { onApi: (api: DockviewApi) => void }) {
  const onReady = (e: DockviewReadyEvent) => {
    const saved = localStorage.getItem(KEY)
    try {
      if (saved) { e.api.fromJSON(JSON.parse(saved)); addMissing(e.api) }
      else defaultLayout(e.api)
    } catch {
      defaultLayout(e.api)
    }
    e.api.onDidLayoutChange(() => localStorage.setItem(KEY, JSON.stringify(e.api.toJSON())))
    // Other panels can bring a panel to the front (e.g. timeline reference block → References)
    window.addEventListener('draftmaker:show-panel', (ev) => {
      const id = (ev as CustomEvent<string>).detail
      const p = e.api.getPanel(id)
      if (p) p.api.setActive()
      else if (PANELS[id]) e.api.addPanel({ id, component: id, title: PANELS[id].title, floating: { width: 480, height: 420 } })
    })
    onApi(e.api); if (import.meta.env.DEV) (window as any).__dv = e.api
  }
  return <DockviewReact className="dock" theme={themeAbyss} components={components} onReady={onReady} />
}

/** Header menu: re-open closed panels, reset layout. */
export function PanelsMenu({ api }: { api: DockviewApi | null }) {
  const [open, setOpen] = useState(false)
  const [, force] = useState(0)
  useEffect(() => {
    if (!api) return
    const d1 = api.onDidAddPanel(() => force((n) => n + 1))
    const d2 = api.onDidRemovePanel(() => force((n) => n + 1))
    return () => { d1.dispose(); d2.dispose() }
  }, [api])
  if (!api) return null
  const toggle = (id: string) => {
    const p = api.getPanel(id)
    if (p) api.removePanel(p)
    else api.addPanel({ id, component: id, title: PANELS[id].title, floating: { width: 480, height: 360 } })
  }
  return (
    <div className="menu">
      <button onClick={() => setOpen(!open)}>Panels</button>
      {open && (
        <div className="menu-pop" onMouseLeave={() => setOpen(false)}>
          {Object.entries(PANELS).map(([id, p]) => (
            <label key={id}><input type="checkbox" checked={!!api.getPanel(id)} onChange={() => toggle(id)} /> {p.title}</label>
          ))}
          <hr />
          <button onClick={() => { localStorage.removeItem(KEY); defaultLayout(api); setOpen(false) }}>Reset layout</button>
          <p className="muted small">Drag tabs to move panels. Drag edges to resize.</p>
        </div>
      )}
    </div>
  )
}

