/** A video file in the footage bin (from Google Drive or picked from disk). */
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
export interface TLScript { id: string; text: string; start: number; dur: number }
/** A reference placed on the reference track (title/tags copied so export works offline). */
export interface TLRef { id: string; refId: string; title: string; tags: string[]; start: number; dur: number }

/** Motion-graphics plan item (MG track). `preset` names an After Effects preset from the studio library. */
export const MG_TYPES = [
  'Title / Lower third', 'Photo pop-up', 'Map', 'Document / Evidence highlight',
  'Timeline / Date card', 'Quote card', 'Transition', 'Other',
] as const
export type MgType = (typeof MG_TYPES)[number]
export interface TLMg { id: string; start: number; dur: number; type: MgType; text: string; notes: string; preset?: string; asset?: string }

/** Sound-design plan item (SFX / Music track). `asset` = link or library file name. */
export const SFX_KINDS = ['SFX', 'Music', 'Ambience', 'Riser / Hit', 'Silence / Drop'] as const
export type SfxKind = (typeof SFX_KINDS)[number]
export interface TLSfx { id: string; start: number; dur: number; kind: SfxKind; desc: string; notes: string; asset?: string }

/** Distinct, readable colours per type (used on the timeline and for Premiere clip labels). */
export const MG_COLORS: Record<MgType, string> = {
  'Title / Lower third': '#e8b04b', 'Photo pop-up': '#5fb8f0', Map: '#5ccf8a', 'Document / Evidence highlight': '#f07a5a',
  'Timeline / Date card': '#b98cf0', 'Quote card': '#f0d35a', Transition: '#8f9bb3', Other: '#c9c9cf',
}
export const SFX_COLORS: Record<SfxKind, string> = {
  SFX: '#ff8a65', Music: '#4dd0c8', Ambience: '#81a8e8', 'Riser / Hit': '#ef5d8f', 'Silence / Drop': '#9e9ea8',
}

/** Short tags shown on timeline blocks (the full type is in the tooltip / editor). */
export const MG_SHORT: Record<MgType, string> = {
  'Title / Lower third': 'TITLE', 'Photo pop-up': 'PHOTO', Map: 'MAP', 'Document / Evidence highlight': 'DOC',
  'Timeline / Date card': 'DATE', 'Quote card': 'QUOTE', Transition: 'TRANS', Other: 'MG',
}
export const SFX_SHORT: Record<SfxKind, string> = { SFX: 'SFX', Music: 'MUSIC', Ambience: 'AMB', 'Riser / Hit': 'HIT', 'Silence / Drop': 'DROP' }

export interface TimelineData {
  sources: FootageSource[]
  clips: Clip[]
  video: TLClip[]
  script: TLScript[]
  refs: TLRef[]
  fps: number
  mediaRoot: string // local folder where the same files live, for Premiere relinking
  vLocked?: boolean
  sLocked?: boolean
  rLocked?: boolean
  vMuted?: boolean
  /** Planning tracks. Optional so timelines saved before they existed still load. */
  mg?: TLMg[]
  sfx?: TLSfx[]
  mLocked?: boolean
  aLocked?: boolean
}

export const emptyTimeline = (): TimelineData => ({ sources: [], clips: [], video: [], script: [], refs: [], mg: [], sfx: [], fps: 25, mediaRoot: '' })

export const clipLen = (c: TLClip) => c.out - c.in
export const clipEnd = (c: TLClip) => c.start + c.out - c.in
export const totalDuration = (d: TimelineData) =>
  Math.max(0, ...d.video.map(clipEnd), ...d.script.map((s) => s.start + s.dur), ...(d.refs ?? []).map((s) => s.start + s.dur),
    ...(d.mg ?? []).map((s) => s.start + s.dur), ...(d.sfx ?? []).map((s) => s.start + s.dur))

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
