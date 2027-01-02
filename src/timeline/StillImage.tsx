import { useEffect, useState } from 'react'
import { clipUrl, driveThumb } from './drive'
import type { Clip } from './types'

/** A still image, filling its box. Drive pictures the browser can't show (HEIC) fall back to Drive's own preview. */
export function StillImage({ clip }: { clip: Clip }) {
  const url = clipUrl(clip), preview = clip.driveId ? driveThumb(clip.driveId, 1920) : null
  const [failed, setFailed] = useState(0)
  useEffect(() => { setFailed(0) }, [url])
  const src = [url, preview].filter(Boolean)[failed]
  return src ? <img className="still" src={src} alt={clip.name} referrerPolicy="no-referrer" draggable={false} onError={() => setFailed((n) => n + 1)} />
    : <div className="pl-gap err small pl-err">This image could not be loaded.</div>
}
