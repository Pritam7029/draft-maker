import { supabase } from '../lib/store'
import type { ScriptItem } from '../lib/links'
import { uploadFile } from '../refs/store'
import { fetchFile } from './drive'
import { addUpload } from './uploads'
import type { Clip } from './types'

/** Opens the videos and images a script links to, as clips that can go in the footage bin. */
export interface Media { clip: Clip; sure: boolean } // sure = false: the picture was guessed from a page

const MIME: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif' }
const ext = (u: string) => u.split(/[?#]/)[0].split('.').pop()!.toLowerCase()

const measure = (url: string) => new Promise<{ width: number; height: number }>((res, rej) => {
  const i = new Image()
  i.onload = () => res({ width: i.naturalWidth, height: i.naturalHeight })
  i.onerror = () => rej(new Error('The browser can’t show this picture.'))
  i.src = url
})

function probeVideo(url: string) {
  const v = document.createElement('video')
  v.preload = 'metadata'
  return new Promise<Pick<Clip, 'duration' | 'width' | 'height'>>((res, rej) => {
    const no = () => rej(new Error('This video can’t be opened from here.'))
    v.onloadedmetadata = () => res({ duration: isFinite(v.duration) ? v.duration : undefined, width: v.videoWidth, height: v.videoHeight })
    v.onerror = no
    setTimeout(no, 20000)
    v.src = url
  }).finally(() => v.removeAttribute('src'))
}

/** The clip for this link if the project already has it. */
export const existing = (clips: Clip[], i: ScriptItem) =>
  clips.find((c) => (i.driveId ? c.driveId === i.driveId : c.link === i.href || (c.origin === 'url' && c.url === i.href)))

/** Two links to one Drive file are one source, even if the addresses differ. */
export const sourceKey = (i: ScriptItem) => i.driveId ?? i.href

export async function openLink(i: ScriptItem, scriptId: string): Promise<Media> {
  if (i.kind === 'drive') return { clip: await fetchFile(i.driveId!, i.resourceKey), sure: true }
  const clip: Clip = { id: crypto.randomUUID(), name: '', origin: 'url' }
  if (i.kind === 'video') {
    const name = decodeURIComponent(new URL(i.href).pathname.split('/').pop()!)
    return { clip: { ...clip, name, url: i.href, mime: 'video/mp4', ...(await probeVideo(i.href)) }, sure: true }
  }
  if (!supabase) throw new Error('Saving pictures from links needs the online version.')
  const { data, error } = await supabase.functions.invoke('grab-image', { body: { script_id: scriptId, url: i.href } })
  if (error) throw new Error('The picture could not be fetched.')
  if (data.error) throw new Error(data.error)
  return { clip: { ...clip, name: data.name || `Image.${ext(data.url)}`, url: data.url, thumb: data.url, link: i.href, mime: MIME[ext(data.url)] ?? 'image/jpeg', ...(await measure(data.url)) }, sure: data.sure }
}

/** Use a picture from this computer (picked or pasted) for a link that couldn't be opened. */
export async function useFile(i: ScriptItem, file: File): Promise<Media> {
  if (!file.type.startsWith('image/')) throw new Error('Pick an image file.')
  const local = URL.createObjectURL(file)
  const size = await measure(local).finally(() => URL.revokeObjectURL(local))
  const clip: Clip = { id: crypto.randomUUID(), name: file.name || 'Image.png', origin: 'url', link: i.href, mime: file.type, size: file.size, ...size }
  if (!supabase) { addUpload(clip.id, file); return { clip: { ...clip, origin: 'local' }, sure: true } }
  const { url } = await uploadFile(clip.id, file)
  return { clip: { ...clip, url, thumb: url }, sure: true }
}
