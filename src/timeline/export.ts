import { clipEnd, totalDuration, type Clip, type MgType, type TimelineData, type TLMg, type TLSfx } from './types'
import { stackRows } from './ops'

/** Premiere Pro / Final Cut 7 XML (xmeml v4). File > Import in Premiere opens it as a sequence. */
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Seconds → sequence frames (29.97 etc. count real frames at 30000/1001). */
export const frames = (fps: number) => {
  const r = rate(fps)
  return (s: number) => Math.round(s * r.timebase * (r.ntsc ? 1000 / 1001 : 1))
}

export interface ExportOptions {
  /** Also lay MG items on V2+ as disabled colour-matte placeholders titled with the MG text. */
  placeholders?: boolean
}

/* ---------- MG / sound markers + cue sheet ---------- */
const DASH = ' \u2014 '
export const mgName = (m: TLMg) => `MG: ${m.type}${(m.preset?.trim() || m.text.trim()) ? DASH + (m.preset?.trim() || m.text.trim()) : ''}`
export const sfxName = (a: TLSfx) => `SFX: ${a.kind}${a.desc.trim() ? DASH + a.desc.trim() : ''}`
const joinNote = (parts: (string | false | undefined)[]) => parts.map((p) => (p || '').trim()).filter(Boolean).join(' | ')
export const mgComment = (m: TLMg) =>
  joinNote([m.preset?.trim() && m.text.trim() && `Text: ${m.text}`, m.notes, m.asset && `Asset: ${m.asset}`])
export const sfxComment = (a: TLSfx) => joinNote([a.notes, a.asset && `Asset: ${a.asset}`])

/** Premiere label colour names, one per MG type (clip labels on the optional placeholder track). */
const MG_LABEL: Record<MgType, string> = {
  'Title / Lower third': 'Mango', 'Photo pop-up': 'Cerulean', Map: 'Forest', 'Document / Evidence highlight': 'Rose',
  'Timeline / Date card': 'Lavender', 'Quote card': 'Yellow', Transition: 'Tan', Other: 'Iris',
}
const MG_RGB: Record<MgType, [number, number, number]> = {
  'Title / Lower third': [232, 176, 75], 'Photo pop-up': [95, 184, 240], Map: [92, 207, 138], 'Document / Evidence highlight': [240, 122, 90],
  'Timeline / Date card': [185, 140, 240], 'Quote card': [240, 211, 90], Transition: [143, 155, 179], Other: [201, 201, 207],
}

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

export function toFcpXml(d: TimelineData, name: string, opts: ExportOptions = {}): string {
  const r = rate(d.fps)
  const f = frames(d.fps)
  const byId = new Map(d.clips.map((c) => [c.id, c]))
  const video = [...d.video].sort((a, b) => a.start - b.start).filter((v) => byId.has(v.clipId))
  const first = video.map((v) => byId.get(v.clipId)!).find((c) => c.width)
  const W = first?.width ?? 1920, H = first?.height ?? 1080
  const seen = new Set<string>()
  const fileXml = (c: Clip, srcDur: number) => {
    const id = `file-${c.id}`
    if (seen.has(id)) return `<file id="${id}"/>`
    seen.add(id)
    return `<file id="${id}"><name>${esc(c.name)}</name><pathurl>${esc(pathUrl(d.mediaRoot, c))}</pathurl>${r.xml}<duration>${srcDur}</duration>` +
      `<media><video><samplecharacteristics><width>${c.width ?? W}</width><height>${c.height ?? H}</height></samplecharacteristics></video>` +
      `<audio><samplecharacteristics><depth>16</depth><samplerate>48000</samplerate></samplecharacteristics><channelcount>2</channelcount></audio></media></file>`
  }
  const items = video.map((v, i) => {
    const c = byId.get(v.clipId)!
    const srcDur = f(Math.max(c.duration ?? v.out, v.out))
    return { v, c, i, srcDur, start: f(v.start), end: f(clipEnd(v)), in: f(v.in), out: f(v.in) + (f(clipEnd(v)) - f(v.start)) }
  })
  const links = (i: number) =>
    `<link><linkclipref>v-${i}</linkclipref><mediatype>video</mediatype><trackindex>1</trackindex><clipindex>${i + 1}</clipindex></link>` +
    [1, 2].map((t) => `<link><linkclipref>a${t}-${i}</linkclipref><mediatype>audio</mediatype><trackindex>${t}</trackindex><clipindex>${i + 1}</clipindex><groupindex>1</groupindex></link>`).join('')
  const common = (x: (typeof items)[0]) =>
    `<name>${esc(x.c.name)}</name><enabled>TRUE</enabled><duration>${x.srcDur}</duration>${r.xml}<start>${x.start}</start><end>${x.end}</end><in>${x.in}</in><out>${x.out}</out>`
  const vTrack = items.map((x) => `<clipitem id="v-${x.i}">${common(x)}${fileXml(x.c, x.srcDur)}${links(x.i)}</clipitem>`).join('\n')
  const aTrack = (t: number) => items.map((x) =>
    `<clipitem id="a${t}-${x.i}">${common(x)}<file id="file-${x.c.id}"/><sourcetrack><mediatype>audio</mediatype><trackindex>${t}</trackindex></sourcetrack>${links(x.i)}</clipitem>`).join('\n')
  const markers = [...d.script].sort((a, b) => a.start - b.start).map((s, i) =>
    `<marker><name>${esc(`Script ${i + 1}: ${s.text.slice(0, 60)}`)}</name><comment>${esc(s.text)}</comment><in>${f(s.start)}</in><out>${f(s.start + s.dur)}</out></marker>`).join('\n')
  // Reference blocks become markers named by their tags only
  const refMarkers = [...(d.refs ?? [])].sort((a, b) => a.start - b.start).map((r) =>
    `<marker><name>${esc(r.tags.length ? r.tags.map((t) => '#' + t).join(' ') : r.title)}</name><comment></comment><in>${f(r.start)}</in><out>${f(r.start + r.dur)}</out></marker>`).join('\n')
  // Motion-graphics and sound-design plans become sequence markers (Window > Markers in Premiere)
  const mg = [...(d.mg ?? [])].sort((a, b) => a.start - b.start)
  const sfx = [...(d.sfx ?? [])].sort((a, b) => a.start - b.start)
  const marker = (n: string, c: string, s: number, dur: number) => {
    const i = f(s)
    return `<marker><name>${esc(n)}</name><comment>${esc(c)}</comment><in>${i}</in><out>${Math.max(i + 1, f(s + dur))}</out></marker>`
  }
  const planMarkers = [
    ...mg.map((m) => ({ t: m.start, x: marker(mgName(m), mgComment(m), m.start, m.dur) })),
    ...sfx.map((a) => ({ t: a.start, x: marker(sfxName(a), sfxComment(a), a.start, a.dur) })),
  ].sort((a, b) => a.t - b.t).map((m) => m.x).join('\n')
  // Optional placeholders: one video track per stacked MG row (a track can't hold overlapping clips)
  let phTracks = ''
  if (opts.placeholders && mg.length) {
    const { row, rows } = stackRows(mg)
    for (let ri = 0; ri < rows; ri++) {
      const its = mg.filter((m) => row.get(m.id) === ri).map((m, k) => {
        const st = f(m.start), en = Math.max(st + 1, f(m.start + m.dur)), len = en - st
        const [red, green, blue] = MG_RGB[m.type] ?? MG_RGB.Other
        const title = m.text.trim() || m.preset?.trim() || m.type
        return `<generatoritem id="mg-${ri}-${k}"><name>${esc(`MG: ${title}`)}</name><enabled>FALSE</enabled><duration>${len}</duration>${r.xml}` +
          `<start>${st}</start><end>${en}</end><in>0</in><out>${len}</out>` +
          `<effect><name>Color</name><effectid>Color</effectid><effectcategory>Matte</effectcategory><effecttype>generator</effecttype><mediatype>video</mediatype>` +
          `<parameter><parameterid>fillcolor</parameterid><name>Color</name><value><alpha>255</alpha><red>${red}</red><green>${green}</green><blue>${blue}</blue></value></parameter></effect>` +
          `<labels><label2>${MG_LABEL[m.type] ?? 'Iris'}</label2></labels>` +
          `<comments><mastercomment1>${esc(mgName(m))}</mastercomment1><mastercomment2>${esc(mgComment(m))}</mastercomment2></comments></generatoritem>`
      })
      phTracks += `\n<track>\n${its.join('\n')}\n</track>`
    }
  }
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
</track>${phTracks}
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
${planMarkers}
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

/** Non-drop-frame timecode HH:MM:SS:FF, matching the NDF sequence the XML creates. */
export function timecode(s: number, fps: number) {
  const tb = rate(fps).timebase
  const n = frames(fps)(s)
  const p = (x: number) => String(x).padStart(2, '0')
  return `${p(Math.floor(n / (tb * 3600)))}:${p(Math.floor(n / (tb * 60)) % 60)}:${p(Math.floor(n / tb) % 60)}:${p(n % tb)}`
}

/** MG + sound cue sheet for the team (CSV, opens in Excel / Google Sheets). */
export function toCueSheet(d: TimelineData): string {
  const cell = (v: string) => {
    let x = v.replace(/\r?\n/g, ' ')
    if (/^[=+\-@\t]/.test(x)) x = "'" + x // keep spreadsheets from treating text as a formula
    return /[",]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x
  }
  const tc = (s: number) => timecode(s, d.fps)
  const rows = [
    ...(d.mg ?? []).map((m) => ({ t: m.start, r: [tc(m.start), tc(m.start + m.dur), tc(m.dur), 'MG', m.type, m.text, [m.preset, m.asset].filter(Boolean).join(' | '), m.notes] })),
    ...(d.sfx ?? []).map((a) => ({ t: a.start, r: [tc(a.start), tc(a.start + a.dur), tc(a.dur), 'Sound', a.kind, a.desc, a.asset ?? '', a.notes] })),
  ].sort((a, b) => a.t - b.t)
  const head = ['TC In', 'TC Out', 'Duration', 'Track', 'Type', 'Text / Description', 'Preset / Asset', 'Notes']
  return '\uFEFF' + [head, ...rows.map((x) => x.r)].map((r) => r.map((v) => cell(String(v ?? ''))).join(',')).join('\r\n') + '\r\n'
}

export function download(name: string, text: string, type = 'application/xml') {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([text], { type }))
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
