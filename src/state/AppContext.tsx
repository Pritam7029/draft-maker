import { createContext, useContext } from 'react'
import type { Script } from '../lib/types'

/** Lets other panels (e.g. AI chat) read the script and drop comments into it. */
export interface ScriptApi {
  /** Plain text of the open script. */
  getText(): string
  /** Save pending edits now. Returns false if they could not be saved. */
  flush(): Promise<boolean>
  /** Current HTML of the open script, including unsaved typing. */
  getHtml(): string
  /** Anchor a comment on the first match of `quote`. Returns false if the quote isn't found. */
  addComment(quote: string, body: string, author?: string): Promise<boolean>
}

export interface AppState {
  current: Script | null
  setCurrent(s: Script | null): void
  /** Versions of the open project, oldest first. Their text may be out of date; `current` is the open one. */
  versions: Script[]
  openVersion(id: string): Promise<void>
  /** Copy the open version (script, comments, timeline) into a new one and open it. */
  saveAsVersion(): Promise<void>
  onScriptSaved(s: Script): void
  openUpload(): void
  scriptApi: { current: ScriptApi | null }
}

export const AppContext = createContext<AppState>(null as unknown as AppState)
export const useApp = () => useContext(AppContext)
