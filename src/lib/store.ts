import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Comment, Member, Script } from './types'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined

export const supabase: SupabaseClient | null = url && key ? createClient(url, key) : null
export const cloud = !!supabase

export interface Store {
  listScripts(): Promise<Script[]>
  saveScript(s: Script, file?: File): Promise<void>
  getScript(id: string): Promise<Script | null>
  /** Change only the given fields, so an old copy of the script text is never written back. */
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
  async patchScript(id, fields) {
    write('scripts', read<Script>('scripts').map((x) => (x.id === id ? { ...x, ...fields } : x)))
  },
  async saveHtml(id, html, base) {
    const all = read<Script>('scripts')
    if (all.find((x) => x.id === id)?.updated_at !== base) return null
    const updated_at = new Date().toISOString()
    write('scripts', all.map((x) => (x.id === id ? { ...x, html, updated_at } : x)))
    return updated_at
  },
  async deleteScript(id) {
    write('scripts', read<Script>('scripts').filter((x) => x.id !== id))
    write('comments', read<Comment>('comments').filter((x) => x.script_id !== id))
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
  async patchScript(id, fields) {
    const { error } = await sb.from('scripts').update(fields).eq('id', id)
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
