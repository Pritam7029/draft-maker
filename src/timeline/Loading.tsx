import { useEffect, useState, type RefObject } from 'react'

/** Track whether a <video> is still loading/buffering. */
export function useVideoLoading(ref: RefObject<HTMLVideoElement | null>, src: string | null) {
  const [loading, setLoading] = useState(!!src)
  useEffect(() => {
    const v = ref.current
    if (!v || !src) { setLoading(false); return }
    setLoading(v.readyState < 3)
    const on = () => setLoading(true)
    const off = () => setLoading(false)
    const evOn = ['loadstart', 'waiting', 'seeking', 'stalled']
    const evOff = ['canplay', 'playing', 'seeked', 'error', 'loadeddata']
    evOn.forEach((e) => v.addEventListener(e, on)); evOff.forEach((e) => v.addEventListener(e, off))
    return () => { evOn.forEach((e) => v.removeEventListener(e, on)); evOff.forEach((e) => v.removeEventListener(e, off)) }
  }, [ref, src])
  return loading
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="spin-wrap" aria-live="polite">
      <div className="spinner" />
      {label && <span>{label}</span>}
    </div>
  )
}
