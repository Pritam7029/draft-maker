/**
 * Export check: builds a sample timeline (A-roll, script, refs, MG, sound), runs toFcpXml at 25 and 29.97 fps,
 * checks the XML is well-formed (xmllint) and that the MG / sound markers land on the right frames.
 * Run: npm run test:export   (optional: OUT_DIR=/some/dir to save the sample XML + cue sheet)
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { toCueSheet, toFcpXml, timecode } from '../src/timeline/export'
import type { TimelineData } from '../src/timeline/types'

let failed = 0
const ok = (cond: unknown, msg: string) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`); if (!cond) failed++ }

const sample = (fps: number): TimelineData => ({
  fps, mediaRoot: 'D:\\Footage', sources: [],
  clips: [
    { id: 'c1', name: 'Interview_A.mp4', origin: 'local', duration: 120, width: 1920, height: 1080 },
    { id: 'c2', name: 'Broll_Street.mov', origin: 'local', duration: 40, width: 1920, height: 1080 },
  ],
  video: [
    { id: 'v1', clipId: 'c1', start: 0, in: 5, out: 20 },
    { id: 'v2', clipId: 'c2', start: 15, in: 0, out: 10 },
  ],
  script: [
    { id: 's1', text: 'On the night of 14 March, the call came in at 2:14 a.m.', start: 0, dur: 6 },
    { id: 's2', text: 'Police found the door unlocked & the lights still on.', start: 8, dur: 5 },
  ],
  refs: [{ id: 'r1', refId: 'ref-1', title: 'Archive news', tags: ['news', 'archive'], start: 2, dur: 4 }],
  mg: [
    { id: 'm1', start: 1, dur: 4, type: 'Timeline / Date card', text: '14 March 2009', notes: 'Hold on the date', preset: 'Date card' },
    { id: 'm2', start: 12, dur: 4, type: 'Photo pop-up', text: 'Victim photo <family archive>', notes: 'Slow push in', preset: 'Photo pop-up', asset: 'https://drive.google.com/file/d/abc/view' },
    { id: 'm3', start: 13, dur: 3, type: 'Title / Lower third', text: 'Det. R. Sharma — Lead investigator', notes: '' }, // overlaps m2
  ],
  sfx: [
    { id: 'a1', start: 0, dur: 20, kind: 'Music', desc: 'Low tension bed', notes: 'Duck under VO', asset: 'Music/Tension_Bed_02.wav' },
    { id: 'a2', start: 3.6, dur: 1, kind: 'SFX', desc: 'Phone ring', notes: '' },
    { id: 'a3', start: 11.5, dur: 1.5, kind: 'Riser / Hit', desc: 'Riser into photo', notes: '"Big" hit at end' },
  ],
})

const run = (fps: number, expect: Record<string, [number, number]>, placeholders: boolean) => {
  const d = sample(fps)
  const xml = toFcpXml(d, 'Sample — Crime Collector', { placeholders })
  console.log(`\n# ${fps} fps, placeholders ${placeholders ? 'on' : 'off'}`)
  // Well-formed XML
  let wellFormed = true
  try { execFileSync('xmllint', ['--noout', '-'], { input: xml, stdio: ['pipe', 'pipe', 'pipe'] }) } catch (e) { wellFormed = false; console.log(String((e as { stderr?: Buffer }).stderr ?? e)) }
  ok(wellFormed, 'XML parses (xmllint --noout)')
  const xp = (q: string) => execFileSync('xmllint', ['--xpath', q, '-'], { input: xml }).toString().trim()
  ok(xp('count(/xmeml/sequence/marker)') === String(2 + 1 + 3 + 3), 'sequence has 9 markers (2 script, 1 ref, 3 MG, 3 sound)')
  ok(xp(`/xmeml/sequence/rate/timebase/text()`) === String(Math.round(fps)) && xp('/xmeml/sequence/rate/ntsc/text()') === (fps % 1 ? 'TRUE' : 'FALSE'), 'sequence rate / ntsc')
  for (const [name, [i, o]] of Object.entries(expect)) {
    const m = xp(`/xmeml/sequence/marker[name="${name}"]/in/text()`), n = xp(`/xmeml/sequence/marker[name="${name}"]/out/text()`)
    ok(m === String(i) && n === String(o), `marker "${name}" in=${m} out=${n} (expected ${i}/${o})`)
  }
  ok(xp('string(/xmeml/sequence/marker[name="MG: Photo pop-up \u2014 Photo pop-up"]/comment)') ===
    'Text: Victim photo <family archive> | Slow push in | Asset: https://drive.google.com/file/d/abc/view', 'MG comment = text + notes + asset link (escaped)')
  ok(xp('string(/xmeml/sequence/marker[name="SFX: Music \u2014 Low tension bed"]/comment)') === 'Duck under VO | Asset: Music/Tension_Bed_02.wav', 'SFX comment = notes + asset')
  const vTracks = Number(xp('count(/xmeml/sequence/media/video/track)'))
  const gens = Number(xp('count(//generatoritem)'))
  if (placeholders) {
    ok(vTracks === 3 && gens === 3, `placeholders: 3 colour mattes on V2+V3 (overlapping MG stacked), got ${gens} on ${vTracks} tracks`)
    ok(xp('string(/xmeml/sequence/media/video/track[2]/generatoritem[1]/name)') === 'MG: 14 March 2009', 'placeholder named after the MG text')
  } else ok(vTracks === 1 && gens === 0, 'no placeholder tracks when the option is off')
  // No clip overlaps within any video track (Premiere rejects/clobbers overlapping items)
  for (let t = 1; t <= vTracks; t++) {
    const starts = xp(`/xmeml/sequence/media/video/track[${t}]/*/start/text()`).split(/\s+/).filter(Boolean).map(Number)
    const ends = xp(`/xmeml/sequence/media/video/track[${t}]/*/end/text()`).split(/\s+/).filter(Boolean).map(Number)
    ok(starts.every((s, k) => k === 0 || s >= ends[k - 1]), `V${t}: no overlapping items`)
  }
  return xml
}

// 25 fps: frames = seconds × 25
const x25 = run(25, {
  'MG: Timeline / Date card \u2014 Date card': [25, 125],
  'MG: Photo pop-up \u2014 Photo pop-up': [300, 400],
  'MG: Title / Lower third \u2014 Det. R. Sharma \u2014 Lead investigator': [325, 400],
  'SFX: SFX \u2014 Phone ring': [90, 115],
  'SFX: Riser / Hit \u2014 Riser into photo': [288, 325], // 11.5 s = 287.5 → 288
}, true)
// 29.97 fps: timebase 30, NTSC, frames = round(seconds × 30000/1001)
run(29.97, {
  'MG: Timeline / Date card \u2014 Date card': [30, 150], // 29.97 → 30, 149.85 → 150
  'MG: Photo pop-up \u2014 Photo pop-up': [360, 480], // 359.64 → 360, 479.52 → 480
  'SFX: SFX \u2014 Phone ring': [108, 138], // 107.89 → 108, 137.86 → 138
  'SFX: Riser / Hit \u2014 Riser into photo': [345, 390], // 344.66 → 345, 389.61 → 390
}, false)

// Timelines saved before the planning tracks existed still export
const old = sample(25) as Partial<TimelineData>
delete old.mg; delete old.sfx
let oldOk = true
try { execFileSync('xmllint', ['--noout', '-'], { input: toFcpXml(old as TimelineData, 'old') }) } catch { oldOk = false }
ok(oldOk, 'old timeline without mg/sfx exports valid XML')

// Cue sheet
const csv = toCueSheet(sample(25))
const lines = csv.replace(/^\uFEFF/, '').trim().split('\r\n')
console.log('\n# cue sheet')
ok(lines.length === 7, `cue sheet: header + 6 rows (got ${lines.length})`)
ok(lines[1].startsWith('00:00:00:00,00:00:20:00,00:00:20:00,Sound,Music,Low tension bed'), 'first row = music bed at 00:00:00:00')
ok(lines.some((l) => l.startsWith('00:00:12:00,00:00:16:00,00:00:04:00,MG,Photo pop-up,Victim photo <family archive>,Photo pop-up | https://')), 'MG row with preset + asset')
ok(lines.some((l) => l.includes('"""Big"" hit at end"')), 'CSV quotes escaped')
ok(timecode(12, 29.97) === '00:00:12:00' && timecode(60, 25) === '00:01:00:00', 'timecode helper')

const outDir = process.env.OUT_DIR
if (outDir) {
  mkdirSync(outDir, { recursive: true })
  writeFileSync(join(outDir, 'crime-collector-sample-export.xml'), x25)
  writeFileSync(join(outDir, 'crime-collector-sample-cue-sheet.csv'), csv)
  console.log(`\nSaved sample XML + cue sheet to ${outDir}`)
}
console.log(failed ? `\n${failed} check(s) failed` : '\nAll export checks passed')
process.exit(failed ? 1 : 0)
