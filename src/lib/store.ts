import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Comment, Member, Script } from './types'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined

export const supabase: SupabaseClient | null = url && key ? createClient(url, key) : null
export const cloud = !!supabase

/** Id of the project a version belongs to. */
export const rootId = (s: Script) => s.parent_id ?? s.id
export const versionNo = (s: Script) => s.version_no ?? 1
export const versionLabel = (s: Pick<Script, 'version_no' | 'version_name'>) => s.version_name || `Version ${s.version_no ?? 1}`

export interface Store {
  /** Every version of every project. */
  listScripts(): Promise<Script[]>
  saveScript(s: Script, file?: File): Promise<void>
  getScript(id: string): Promise<Script | null>
  /** All versions of a project, oldest first. */
  listVersions(root: string): Promise<Script[]>
  /** Copy a version with its comments and timeline into a new version. The source stays as it is. */
  saveAsVersion(id: string): Promise<Script>
  /** Add an empty version to the same project. Keeps the footage list; no text, comments or timeline items. */
  newBlankVersion(id: string): Promise<Script>
  /** Rename one version's tab. null goes back to "Version N". */
  renameVersion(id: string, name: string | null): Promise<void>
  /** Change the given project fields on all its versions. Never writes script text. Takes the project's (version 1's) id. */
  patchScript(id: string, fields: Partial<Pick<Script, 'title' | 'status' | 'assignee_id'>>): Promise<void>
  /** Save the text only if the script is still at version `base`. Returns the new version, or null if someone else changed it. */
  saveHtml(id: string, html: string, base: string): Promise<string | null>
  deleteScript(id: string): Promise<void>
  listComments(scriptId: string): Promise<Comment[]>
  saveComment(c: Comment): Promise<void>
  deleteComment(id: string): Promise<void>
  listMembers(): Promise<Member[]>
  saveMember(m: Member): Promise<void>
  deleteMember(id: string): Promise<void>
}

/* ---------- Local (browser) store: used when Supabase isn't configured ---------- */
const LS = 'draftmaker:'
const read = <T,>(k: string): T[] => JSON.parse(localStorage.getItem(LS + k) || '[]')
const write = (k: string, v: unknown) => localStorage.setItem(LS + k, JSON.stringify(v))

const localStore: Store = {
  async listScripts() {
    return read<Script>('scripts').sort((a, b) => b.updated_at.localeCompare(a.updated_at))
  },
  async saveScript(s) {
    write('scripts', [s, ...read<Script>('scripts').filter((x) => x.id !== s.id)])
  },
  async getScript(id) {
    return read<Script>('scripts').find((x) => x.id === id) ?? null
  },
  async listVersions(root) {
    return read<Script>('scripts').filter((x) => rootId(x) === root).sort((a, b) => versionNo(a) - versionNo(b))
  },
  async saveAsVersion(id) {
    const all = read<Script>('scripts'), src = all.find((x) => x.id === id)
    if (!src) throw new Error('Script not found')
    const t = new Date().toISOString(), root = rootId(src)
    const copy: Script = {
      ...src, id: crypto.randomUUID(), parent_id: root, version_name: null, created_at: t, updated_at: t,
      version_no: Math.max(...all.filter((x) => rootId(x) === root).map(versionNo)) + 1,
    }
    const comments = read<Comment>('comments')
    const copies = comments.filter((c) => c.script_id === id).map((c) => {
      const cid = crypto.randomUUID()
      copy.html = copy.html.replaceAll(c.id, cid)
      return { ...c, id: cid, script_id: copy.id }
    })
    write('comments', [...comments, ...copies])
    const timeline = localStorage.getItem(LS + 'timeline:' + id)
    if (timeline) localStorage.setItem(LS + 'timeline:' + copy.id, timeline)
    write('scripts', [copy, ...all])
    return copy
  },
  async newBlankVersion(id) {
    const all = read<Script>('scripts'), src = all.find((x) => x.id === id)
    if (!src) throw new Error('Script not found')
    const t = new Date().toISOString(), root = rootId(src)
    const blank: Script = {
      ...src, id: crypto.randomUUID(), parent_id: root, html: '<p></p>', file_path: null, version_name: null, created_at: t, updated_at: t,
      version_no: Math.max(...all.filter((x) => rootId(x) === root).map(versionNo)) + 1,
    }
    const timeline = JSON.parse(localStorage.getItem(LS + 'timeline:' + id) || 'null')
    if (timeline) localStorage.setItem(LS + 'timeline:' + blank.id, JSON.stringify({ ...timeline, video: [], script: [], refs: [], cues: undefined, orderPending: undefined }))
    write('scripts', [blank, ...all])
    return blank
  },
  async renameVersion(id, name) {
    write('scripts', read<Script>('scripts').map((x) => (x.id === id ? { ...x, version_name: name } : x)))
  },
  async patchScript(id, fields) {
    write('scripts', read<Script>('scripts').map((x) => (rootId(x) === id ? { ...x, ...fields } : x)))
  },
  async saveHtml(id, html, base) {
    const all = read<Script>('scripts')
    if (all.find((x) => x.id === id)?.updated_at !== base) return null
    const updated_at = new Date().toISOString()
    write('scripts', all.map((x) => (x.id === id ? { ...x, html, updated_at } : x)))
    return updated_at
  },
  async deleteScript(id) {
    const all = read<Script>('scripts'), gone = new Set(all.filter((x) => x.id === id || x.parent_id === id).map((x) => x.id))
    write('scripts', all.filter((x) => !gone.has(x.id)))
    write('comments', read<Comment>('comments').filter((x) => !gone.has(x.script_id)))
  },
  async listComments(scriptId) {
    return read<Comment>('comments').filter((c) => c.script_id === scriptId)
  },
  async saveComment(c) {
    write('comments', [...read<Comment>('comments').filter((x) => x.id !== c.id), c])
  },
  async deleteComment(id) {
    write('comments', read<Comment>('comments').filter((x) => x.id !== id))
  },
  async listMembers() {
    return read<Member>('members').sort((a, b) => a.created_at.localeCompare(b.created_at))
  },
  async saveMember(m) {
    write('members', [...read<Member>('members').filter((x) => x.id !== m.id), m])
  },
  async deleteMember(id) {
    write('members', read<Member>('members').filter((x) => x.id !== id))
    write('scripts', read<Script>('scripts').map((s) => (s.assignee_id === id ? { ...s, assignee_id: null } : s)))
  },
}

/* ---------- Supabase store ---------- */
const cloudStore = (sb: SupabaseClient): Store => ({
  async listScripts() {
    const { data, error } = await sb.from('scripts').select('*').order('updated_at', { ascending: false })
    if (error) throw error
    return data as Script[]
  },
  async saveScript(s, file) {
    let file_path = s.file_path ?? null
    if (file) {
      const { data: u } = await sb.auth.getUser()
      file_path = `${u.user?.id ?? 'shared'}/${s.id}/${file.name.replace(/[^\w.-]+/g, "_")}`
      const up = await sb.storage.from('scripts').upload(file_path, file, { upsert: true })
      if (up.error) throw up.error
    }
    const { error } = await sb.from('scripts').upsert({ ...s, file_path })
    if (error) throw error
  },
  async getScript(id) {
    const { data, error } = await sb.from('scripts').select('*').eq('id', id).maybeSingle()
    if (error) throw error
    return data as Script | null
  },
  async listVersions(root) {
    const { data, error } = await sb.from('scripts').select('*').or(`id.eq.${root},parent_id.eq.${root}`).order('version_no')
    if (error) throw error
    return data as Script[]
  },
  async saveAsVersion(id) {
    const { data, error } = await sb.rpc('save_as_version', { source_id: id })
    if (error) throw error
    return data as Script
  },
  async newBlankVersion(id) {
    const { data, error } = await sb.rpc('new_blank_version', { source_id: id })
    if (error) throw error
    return data as Script
  },
  async renameVersion(id, name) {
    const { error } = await sb.from('scripts').update({ version_name: name }).eq('id', id)
    if (error) throw error
  },
  async patchScript(id, fields) {
    const { error } = await sb.from('scripts').update(fields).or(`id.eq.${id},parent_id.eq.${id}`)
    if (error) throw error
  },
  async saveHtml(id, html, base) {
    const { data, error } = await sb.from('scripts').update({ html, updated_at: new Date().toISOString() })
      .eq('id', id).eq('updated_at', base).select('updated_at')
    if (error) throw error
    return data[0]?.updated_at ?? null
  },
  async deleteScript(id) {
    const { error } = await sb.from('scripts').delete().eq('id', id)
    if (error) throw error
  },
  async listComments(scriptId) {
    const { data, error } = await sb.from('comments').select('*').eq('script_id', scriptId).order('created_at')
    if (error) throw error
    return data as Comment[]
  },
  async saveComment(c) {
    const { error } = await sb.from('comments').upsert(c)
    if (error) throw error
  },
  async deleteComment(id) {
    const { error } = await sb.from('comments').delete().eq('id', id)
    if (error) throw error
  },
  async listMembers() {
    const { data, error } = await sb.from('team_members').select('*').order('created_at')
    if (error) throw error
    return data as Member[]
  },
  async saveMember(m) {
    const { error } = await sb.from('team_members').upsert(m)
    if (error) throw error
  },
  async deleteMember(id) {
    const { error } = await sb.from('team_members').delete().eq('id', id)
    if (error) throw error
  },
})

export const store: Store = supabase ? cloudStore(supabase) : localStore
