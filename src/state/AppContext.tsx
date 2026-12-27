import { createContext, useContext } from 'react'
import type { Script } from '../lib/types'

/** Lets other panels (e.g. AI chat) read the script and drop comments into it. */
export interface ScriptApi {
  /** Plain text of the open script. */
  getText(): string
  /** Current HTML of the open script, including unsaved typing. */
  getHtml(): string
  /** Anchor a comment on the first match of `quote`. Returns false if the quote isn't found. */
  addComment(quote: string, body: string, author?: string): Promise<boolean>
}

export interface AppState {
  current: Script | null
  setCurrent(s: Script | null): void
  onScriptSaved(s: Script): void
  openUpload(): void
  scriptApi: { current: ScriptApi | null }
}

export const AppContext = createContext<AppState>(null as unknown as AppState)
export const useApp = () => useContext(AppContext)
