import type { FC } from 'react'
import { ScriptPanel } from './ScriptPanel'
import { FootagePanel } from './FootagePanel'
import { TimelinePanel } from './TimelinePanel'
import { ChatPanel } from './ChatPanel'
import { PlayerPanel } from './PlayerPanel'

/**
 * Every dockable panel. To add one: write the component, add an entry here,
 * and (optionally) place it in defaultLayout() in DockLayout.tsx.
 */
export const PANELS: Record<string, { title: string; component: FC }> = {
  script: { title: 'Script', component: ScriptPanel },
  footage: { title: 'Footage', component: FootagePanel },
  timeline: { title: 'Timeline', component: TimelinePanel },
  player: { title: 'Player', component: PlayerPanel },
  chat: { title: 'AI Chat', component: ChatPanel },
}
