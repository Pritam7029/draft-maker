/** A video or still image in the footage bin (from Google Drive or picked from disk). */
export interface Clip {
  id: string
  name: string
  origin: 'drive' | 'local' | 'url'
  url?: string // origin 'url': a directly playable video URL (e.g. an uploaded reference)
  refId?: string // set when the clip came from the reference library
  driveId?: string
  resourceKey?: string
  sourceId?: string // which FootageSource it came from
  folder?: string
  mime?: string
  size?: number
  duration?: number // seconds
  width?: number
  height?: number
  thumb?: string
  chunks?: Chunk[] // saved sub-ranges of this clip
  fromScript?: boolean // linked in the script
  link?: string // the link in the script this image was copied from
}

export interface Chunk { id: string; in: number; out: number }

/** A Drive link the user pasted (folder or file). */
export interface FootageSource {
  id: string
  url: string
  label: string
  driveId: string
  kind: 'folder' | 'file'
  resourceKey?: string
  error?: string
}

/** A clip segment placed on the A-roll track. Times in seconds. */
export interface TLClip { id: string; clipId: string; start: number; in: number; out: number }
/** A script passage placed on the script track. */
export interface TLScript {
  id: string; text: string; start: number; dur: number
  off?: number // seconds into the narration where this block starts (set when a block is cut in two)
}
/** A reference placed on the reference track (title/tags copied so export works offline). */
export interface TLRef { id: string; refId: string; title: string; tags: string[]; start: number; dur: number }

export interface TimelineData {
  sources: FootageSource[]
  clips: Clip[]
  video: TLClip[]
  script: TLScript[]
  refs: TLRef[]
  cues?: { id: string; t: string }[] // footage blocks (id + time text) when script and timeline last agreed
  orderPending?: boolean // blocks were dragged in the script and the new order isn't saved to the timeline yet
  fps: number
  mediaRoot: string // local folder where the same files live, for Premiere relinking
  vLocked?: boolean
  sLocked?: boolean
  rLocked?: boolean
  vMuted?: boolean
  sMuted?: boolean // narration muted
  voice?: { id: string; name: string; model: string } // ElevenLabs voice for the script track
}

export const emptyTimeline = (): TimelineData => ({ sources: [], clips: [], video: [], script: [], refs: [], fps: 25, mediaRoot: '' })

/** Still images have no length of their own: on the timeline they last as long as you stretch them. */
export const STILL_SECONDS = 5
export const isStill = (c: Clip | undefined) => !!c?.mime?.startsWith('image/')

export const clipLen = (c: TLClip) => c.out - c.in
export const clipEnd = (c: TLClip) => c.start + c.out - c.in
export const totalDuration = (d: TimelineData) =>
  Math.max(0, ...d.video.map(clipEnd), ...d.script.map((s) => s.start + s.dur), ...(d.refs ?? []).map((s) => s.start + s.dur))

/** Drag payload MIME types. */
export const DND_CLIP = 'application/x-draft-clip'
export const DND_TLITEM = 'application/x-draft-tlitem'
export interface ClipDrag { clipId: string; in: number; out: number }

/** Words per second used to size a dropped script passage (≈150 wpm). */
export const WPS = 2.5
export const scriptDur = (text: string) => Math.max(1.5, text.trim().split(/\s+/).filter(Boolean).length / WPS)

export const fmtTime = (s: number) => {
  if (!isFinite(s) || s < 0) s = 0
  const m = Math.floor(s / 60)
  const sec = s - m * 60
  return `${m}:${sec.toFixed(1).padStart(4, '0')}`
}
