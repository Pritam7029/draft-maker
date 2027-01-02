import { clipEnd, isStill, totalDuration, type Clip, type TimelineData } from './types'

/** Premiere Pro / Final Cut 7 XML (xmeml v4). File > Import in Premiere opens it as a sequence. */
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function rate(fps: number) {
  const ntsc = Math.abs(fps - Math.round(fps)) > 0.001
  return { timebase: Math.round(fps), ntsc, xml: `<rate><timebase>${Math.round(fps)}</timebase><ntsc>${ntsc ? 'TRUE' : 'FALSE'}</ntsc></rate>` }
}

/** file://localhost/ URL for Premiere; mediaRoot like "D:\\Footage" or "/Users/me/Footage". */
function pathUrl(root: string, c: Clip) {
  const name = c.name
  if (!root) return name
  let p = root.replace(/\\/g, '/').replace(/\/+$/, '')
  if (c.folder && c.origin === 'drive') p += '/' + c.folder
  p += '/' + name
  const enc = p.split('/').map((seg) => encodeURIComponent(seg).replace(/%3A/gi, '%3a')).join('/')
  return 'file://localhost' + (enc.startsWith('/') ? '' : '/') + enc
}

export function toFcpXml(d: TimelineData, name: string): string {
  const r = rate(d.fps)
  const f = (s: number) => Math.round(s * r.timebase * (r.ntsc ? 1000 / 1001 : 1))
  const byId = new Map(d.clips.map((c) => [c.id, c]))
  const video = [...d.video].sort((a, b) => a.start - b.start).filter((v) => byId.has(v.clipId))
  const used = video.map((v) => byId.get(v.clipId)!)
  const first = used.find((c) => c.width && !isStill(c)) // the picture size comes from the footage, not from a photo
  const W = first?.width ?? 1920, H = first?.height ?? 1080
  const seen = new Set<string>()
  const fileXml = (c: Clip, srcDur: number) => {
    const id = `file-${c.id}`
    if (seen.has(id)) return `<file id="${id}"/>`
    seen.add(id)
    return `<file id="${id}"><name>${esc(c.name)}</name><pathurl>${esc(pathUrl(d.mediaRoot, c))}</pathurl>${r.xml}<duration>${srcDur}</duration>` +
      `<media><video><samplecharacteristics><width>${c.width ?? W}</width><height>${c.height ?? H}</height></samplecharacteristics></video>` +
      (isStill(c) ? '' : `<audio><samplecharacteristics><depth>16</depth><samplerate>48000</samplerate></samplecharacteristics><channelcount>2</channelcount></audio>`) + `</media></file>`
  }
  const items = video.map((v, i) => {
    const c = byId.get(v.clipId)!
    const srcDur = f(Math.max(c.duration ?? v.out, v.out))
    return { v, c, i, srcDur, start: f(v.start), end: f(clipEnd(v)), in: f(v.in), out: f(v.in) + (f(clipEnd(v)) - f(v.start)) }
  })
  // Still images have no sound, so they only sit on the video track
  const sound = items.filter((x) => !isStill(x.c))
  const links = (i: number, a = sound.findIndex((x) => x.i === i)) => a < 0 ? '' :
    `<link><linkclipref>v-${i}</linkclipref><mediatype>video</mediatype><trackindex>1</trackindex><clipindex>${i + 1}</clipindex></link>` +
    [1, 2].map((t) => `<link><linkclipref>a${t}-${i}</linkclipref><mediatype>audio</mediatype><trackindex>${t}</trackindex><clipindex>${a + 1}</clipindex><groupindex>1</groupindex></link>`).join('')
  const common = (x: (typeof items)[0]) =>
    `<name>${esc(x.c.name)}</name><enabled>TRUE</enabled><duration>${x.srcDur}</duration>${r.xml}<start>${x.start}</start><end>${x.end}</end><in>${x.in}</in><out>${x.out}</out>`
  const vTrack = items.map((x) => `<clipitem id="v-${x.i}">${common(x)}${fileXml(x.c, x.srcDur)}${links(x.i)}</clipitem>`).join('\n')
  const aTrack = (t: number) => sound.map((x) =>
    `<clipitem id="a${t}-${x.i}">${common(x)}<file id="file-${x.c.id}"/><sourcetrack><mediatype>audio</mediatype><trackindex>${t}</trackindex></sourcetrack>${links(x.i)}</clipitem>`).join('\n')
  const markers = [...d.script].sort((a, b) => a.start - b.start).map((s, i) =>
    `<marker><name>${esc(`Script ${i + 1}: ${s.text.slice(0, 60)}`)}</name><comment>${esc(s.text)}</comment><in>${f(s.start)}</in><out>${f(s.start + s.dur)}</out></marker>`).join('\n')
  // Reference blocks become markers named by their tags only
  const refMarkers = [...(d.refs ?? [])].sort((a, b) => a.start - b.start).map((r) =>
    `<marker><name>${esc(r.tags.length ? r.tags.map((t) => '#' + t).join(' ') : r.title)}</name><comment></comment><in>${f(r.start)}</in><out>${f(r.start + r.dur)}</out></marker>`).join('\n')
  const dur = f(totalDuration(d))
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xmeml>
<xmeml version="4">
<sequence id="sequence-1">
<name>${esc(name)}</name>
<duration>${dur}</duration>
${r.xml}
<timecode>${r.xml}<string>00:00:00:00</string><frame>0</frame><displayformat>NDF</displayformat></timecode>
<media>
<video>
<format><samplecharacteristics>${r.xml}<width>${W}</width><height>${H}</height><pixelaspectratio>square</pixelaspectratio><fielddominance>none</fielddominance></samplecharacteristics></format>
<track>
${vTrack}
</track>
</video>
<audio>
<numOutputChannels>2</numOutputChannels>
<format><samplecharacteristics><depth>16</depth><samplerate>48000</samplerate></samplecharacteristics></format>
<track>
${aTrack(1)}
</track>
<track>
${aTrack(2)}
</track>
</audio>
</media>
${markers}
${refMarkers}
</sequence>
</xmeml>
`
}

/** Script passages as subtitles: Premiere imports .srt as a captions track. */
export function toSrt(d: TimelineData): string {
  const ts = (s: number) => {
    const ms = Math.round(s * 1000)
    const p = (n: number, w = 2) => String(n).padStart(w, '0')
    return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`
  }
  return [...d.script].sort((a, b) => a.start - b.start)
    .map((s, i) => `${i + 1}\n${ts(s.start)} --> ${ts(s.start + s.dur)}\n${s.text}\n`).join('\n')
}

export function download(name: string, text: string, type = 'application/xml') {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([text], { type }))
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
