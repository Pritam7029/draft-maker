import { proxyUrl } from './proxy'
import type { Clip, FootageSource } from './types'

/**
 * Google Drive access.
 * - API key: reads folders/files shared as "Anyone with the link".
 * - OAuth client ID (optional): "Sign in with Google" to read private folders.
 * Video bytes stream through /drive-sw.js (a service worker) so seeking works
 * and the OAuth token can go in a header (Drive refuses tokens in the URL).
 */
const API = 'https://www.googleapis.com/drive/v3'
const FOLDER = 'application/vnd.google-apps.folder'
const SHORTCUT = 'application/vnd.google-apps.shortcut'
const CFG = 'draftmaker:google'

export interface DriveConfig { apiKey: string; clientId: string }
export function getConfig(): DriveConfig {
  const saved = JSON.parse(localStorage.getItem(CFG) || '{}')
  return {
    apiKey: saved.apiKey || (import.meta.env.VITE_GOOGLE_API_KEY as string) || '',
    clientId: saved.clientId || (import.meta.env.VITE_GOOGLE_CLIENT_ID as string) || '',
  }
}
export const setConfig = (c: DriveConfig) => localStorage.setItem(CFG, JSON.stringify(c))

/* ---------- OAuth (Google Identity Services token flow) ---------- */
let token: { value: string; expires: number } | null = null
export const signedIn = () => !!token && token.expires > Date.now()

function loadGis(): Promise<any> {
  const w = window as any
  if (w.google?.accounts?.oauth2) return Promise.resolve(w.google)
  return new Promise((res, rej) => {
    const s = document.createElement('script')
    s.src = 'https://accounts.google.com/gsi/client'
    s.onload = () => res(w.google)
    s.onerror = () => rej(new Error('Could not load Google sign-in'))
    document.head.appendChild(s)
  })
}

export async function signIn(): Promise<void> {
  const { clientId } = getConfig()
  if (!clientId) throw new Error('Add an OAuth client ID in ⚙ settings first')
  const google = await loadGis()
  await new Promise<void>((res, rej) => {
    const client = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: 'https://www.googleapis.com/auth/drive.readonly',
      callback: (r: any) => {
        if (r.error) return rej(new Error(r.error_description || r.error))
        token = { value: r.access_token, expires: Date.now() + (r.expires_in - 60) * 1000 }
        res()
      },
      error_callback: (e: any) => rej(new Error(e?.message || 'Sign-in cancelled')),
    })
    client.requestAccessToken()
  })
}

/* ---------- Links ---------- */
export function parseDriveLink(raw: string): { id: string; kind: 'folder' | 'file'; resourceKey?: string } | null {
  const s = raw.trim()
  if (!s) return null
  let url: URL | null = null
  try { url = new URL(s) } catch { /* maybe a bare id */ }
  const resourceKey = url?.searchParams.get('resourcekey') ?? undefined
  const folder = s.match(/\/folders\/([\w-]{10,})/)
  if (folder) return { id: folder[1], kind: 'folder', resourceKey }
  const file = s.match(/\/(?:file\/d|d)\/([\w-]{10,})/)
  if (file) return { id: file[1], kind: 'file', resourceKey }
  const q = url?.searchParams.get('id')
  if (q) return { id: q, kind: url!.pathname.includes('folder') ? 'folder' : 'file', resourceKey }
  if (/^[\w-]{20,}$/.test(s)) return { id: s, kind: 'folder' }
  return null
}

const withKey = (u: string, key?: string) => (key ? `${u}?resourcekey=${encodeURIComponent(key)}` : u)
/** Page that shows this clip in Google Drive, or null for clips that aren't on Drive (uploads). */
export const driveClipLink = (c: Clip | undefined): string | null =>
  c?.origin === 'drive' && c.driveId ? withKey(`https://drive.google.com/file/d/${c.driveId}/view`, c.resourceKey) : null
/** Page that shows an added folder (or single file) in Google Drive. */
export const driveSourceLink = (s: FootageSource): string =>
  withKey(s.kind === 'folder' ? `https://drive.google.com/drive/folders/${s.driveId}` : `https://drive.google.com/file/d/${s.driveId}/view`, s.resourceKey)

/* ---------- API ---------- */
async function api(path: string, params: Record<string, string>, resourceKeys: string[] = []) {
  const { apiKey } = getConfig()
  const u = new URL(API + path)
  Object.entries(params).forEach(([k, v]) => u.searchParams.set(k, v))
  const headers: Record<string, string> = {}
  if (signedIn()) headers.Authorization = `Bearer ${token!.value}`
  else if (apiKey) u.searchParams.set('key', apiKey)
  else throw new Error('Add a Google API key in ⚙ settings (or sign in with Google)')
  if (resourceKeys.length) headers['X-Goog-Drive-Resource-Keys'] = resourceKeys.join(',')
  const r = await fetch(u, { headers })
  if (!r.ok) {
    let msg = `Drive error ${r.status}`
    try { msg = (await r.json()).error.message } catch { /* keep default */ }
    if (r.status === 404) msg += ' (is it shared as "Anyone with the link", or are you signed in?)'
    else if (/API key not valid/i.test(msg)) msg = 'The Google API key is not valid. Check it in ⚙.'
    else if (/has not been used|is disabled|SERVICE_DISABLED/i.test(msg)) msg = 'Turn on the Google Drive API for the Cloud project that owns this key (APIs & Services → Library → Google Drive API → Enable).'
    else if (/referer|referrer/i.test(msg)) msg = `This API key is restricted to other websites. Add ${location.origin}/* under the key's Website restrictions.`
    throw new Error(msg)
  }
  return r.json()
}

const FIELDS = 'id,name,mimeType,size,thumbnailLink,resourceKey,videoMediaMetadata(width,height,durationMillis),shortcutDetails(targetId,targetMimeType,targetResourceKey)'
const isMedia = (m?: string) => !!m && (m.startsWith('video/') || m.startsWith('audio/') || m.startsWith('image/'))

function toClip(f: any, src: FootageSource, folder: string): Clip {
  const v = f.videoMediaMetadata
  return {
    id: crypto.randomUUID(), name: f.name, origin: 'drive', driveId: f.id, resourceKey: f.resourceKey,
    sourceId: src.id, folder, mime: f.mimeType, size: f.size ? Number(f.size) : undefined,
    duration: v?.durationMillis ? Number(v.durationMillis) / 1000 : undefined,
    width: v?.width, height: v?.height, thumb: f.thumbnailLink,
  }
}

/** Look up one file linked in a script. */
export async function fetchFile(driveId: string, resourceKey?: string): Promise<Clip> {
  const f = await api(`/files/${driveId}`, { fields: FIELDS, supportsAllDrives: 'true' }, resourceKey ? [`${driveId}/${resourceKey}`] : [])
  if (!isMedia(f.mimeType)) throw new Error(`"${f.name}" is not a video or image`)
  // Listed thumbnails expire after a few hours; this address doesn't
  return { ...toClip(f, { id: '' } as FootageSource, ''), sourceId: undefined, folder: undefined, resourceKey: f.resourceKey ?? resourceKey, thumb: driveThumb(driveId, 320) }
}
export const driveThumb = (id: string, width: number) => `https://drive.google.com/thumbnail?id=${id}&sz=w${width}`

/** List every video and image in a Drive folder (and its subfolders, 4 levels deep) or a single file link. */
export async function fetchSource(src: FootageSource): Promise<{ label: string; clips: Clip[] }> {
  const rk = (id: string, key?: string) => (key ? [`${id}/${key}`] : [])
  const root = await api(`/files/${src.driveId}`, { fields: FIELDS, supportsAllDrives: 'true' }, rk(src.driveId, src.resourceKey))
  if (root.mimeType !== FOLDER) {
    if (!isMedia(root.mimeType)) throw new Error(`"${root.name}" is not a video or image`)
    return { label: root.name, clips: [toClip(root, src, '')] }
  }
  const clips: Clip[] = []
  const walk = async (id: string, key: string | undefined, path: string, depth: number) => {
    let pageToken = ''
    do {
      const r = await api('/files', {
        q: `'${id}' in parents and trashed = false`, fields: `nextPageToken,files(${FIELDS})`,
        pageSize: '1000', orderBy: 'name', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
        ...(pageToken ? { pageToken } : {}),
      }, rk(id, key))
      for (const f of r.files) {
        const s = f.shortcutDetails
        if (f.mimeType === FOLDER && depth < 4) await walk(f.id, f.resourceKey, path ? `${path}/${f.name}` : f.name, depth + 1)
        else if (f.mimeType === SHORTCUT && s?.targetMimeType === FOLDER && depth < 4) await walk(s.targetId, s.targetResourceKey, path ? `${path}/${f.name}` : f.name, depth + 1)
        else if (f.mimeType === SHORTCUT && isMedia(s?.targetMimeType)) clips.push(toClip({ ...f, id: s.targetId, mimeType: s.targetMimeType, resourceKey: s.targetResourceKey }, src, path))
        else if (isMedia(f.mimeType)) clips.push(toClip(f, src, path))
      }
      pageToken = r.nextPageToken ?? ''
    } while (pageToken)
  }
  await walk(root.id, src.resourceKey, '', 0)
  return { label: root.name, clips }
}

/* ---------- Playback URLs ---------- */
let swReady: Promise<boolean> | null = null
export function ensureServiceWorker(): Promise<boolean> {
  if (swReady) return swReady
  swReady = (async () => {
    if (!('serviceWorker' in navigator)) return false
    try {
      await navigator.serviceWorker.register('/drive-sw.js')
      await navigator.serviceWorker.ready
      if (navigator.serviceWorker.controller) return true
      // First visit: wait for the worker to take control of this page.
      return await new Promise<boolean>((res) => {
        const t = setTimeout(() => res(false), 4000)
        navigator.serviceWorker.addEventListener('controllerchange', () => { clearTimeout(t); res(true) }, { once: true })
      })
    } catch { return false }
  })()
  return swReady
}

const localUrls = new Map<string, string>()
export function setLocalUrl(clipId: string, url: string | null) {
  if (url) localUrls.set(clipId, url); else localUrls.delete(clipId)
}
export const hasLocalUrl = (clipId: string) => localUrls.has(clipId)

/** URL a <video> element can play for this clip, or null if not playable yet. */
export function clipUrl(c: Clip | undefined): string | null {
  if (!c) return null
  const px = proxyUrl(c)
  if (px) return px
  return originalUrl(c)
}

/** URL of the original (full-quality) file. */
/** URL for grabbing a few frames: Drive files are fetched in small 1 MB pieces to save bandwidth and quota. */
export function frameUrl(c: Clip | undefined): string | null {
  const u = originalUrl(c)
  return u && u.startsWith('/drive-media/') ? `${u}&c=1` : u
}

export function originalUrl(c: Clip | undefined): string | null {
  if (!c) return null
  if (c.origin === 'local') return localUrls.get(c.id) ?? null
  if (c.origin === 'url') return c.url ?? null
  const { apiKey } = getConfig()
  if (navigator.serviceWorker?.controller) {
    const p = new URLSearchParams()
    if (signedIn()) p.set('t', token!.value)
    else if (apiKey) p.set('k', apiKey)
    if (c.resourceKey) p.set('rk', c.resourceKey)
    return `/drive-media/${c.driveId}?${p}`
  }
  if (apiKey) return `${API}/files/${c.driveId}?alt=media&key=${encodeURIComponent(apiKey)}`
  return null
}
