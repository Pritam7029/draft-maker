import { createContext, useContext } from 'react'
import type { Node as PMNode } from '@tiptap/pm/model'
import type { Placement } from '../lib/cueSync'
import type { ScriptItem } from '../lib/links'
import type { Script } from '../lib/types'
import type { Clip } from '../timeline/types'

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
  /** The links in the script with their times. Saves the script first. */
  scanLinks(): Promise<{ doc: PMNode; items: ScriptItem[] }>
  /** Add clips to the footage bin and put footage blocks in the script and on the timeline. False if the script changed since `doc`. */
  placeLinks(doc: PMNode, clips: (have: Clip[]) => Clip[], places: Placement[]): boolean
}

export interface AppState {
  current: Script | null
  setCurrent(s: Script | null): void
  /** Versions of the open project, oldest first. Their text may be out of date; `current` is the open one. */
  versions: Script[]
  openVersion(id: string): Promise<void>
  /** Copy the open version (script, comments, timeline) into a new one and open it. */
  saveAsVersion(): Promise<void>
  /** Add an empty version to this project and open it. */
  newBlankVersion(): Promise<void>
  /** Rename a version's tab. An empty name goes back to "Version N". */
  renameVersion(id: string, name: string): Promise<void>
  onScriptSaved(s: Script): void
  openUpload(): void
  scriptApi: { current: ScriptApi | null }
}

export const AppContext = createContext<AppState>(null as unknown as AppState)
export const useApp = () => useContext(AppContext)
