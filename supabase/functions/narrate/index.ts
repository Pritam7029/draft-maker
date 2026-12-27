// Narration for Draft Maker: turns script lines into speech with ElevenLabs and caches the audio.
// Secrets: ELEVENLABS_API_KEY, and NARRATION_PASSCODE (12+ characters). The site is public, so every
// call must send the passcode in `x-narration-passcode`. Without both secrets the function does nothing.
// Deploy with JWT verification off, because it checks the passcode itself.
import { createClient } from 'npm:@supabase/supabase-js@2'

const API = 'https://api.elevenlabs.io'
const MODELS = ['eleven_v4', 'eleven_multilingual_v2', 'eleven_flash_v2_5']
const MAX_CHARS = 3000 // per line
const URL_TTL = 7 * 24 * 3600
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-narration-passcode',
}
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })

class Fail extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code }
}

async function sha256(s: string) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')
}

function ok<T>(r: { data: T; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message)
  return r.data
}

/** Check the passcode. 10 wrong tries from one address lock it out for 15 minutes. */
async function authorize(req: Request) {
  const want = Deno.env.get('NARRATION_PASSCODE')?.trim() ?? '', apiKey = Deno.env.get('ELEVENLABS_API_KEY')?.trim() ?? ''
  if (!want || !apiKey) throw new Fail(503, 'not_set_up', 'Narration is not set up yet: add ELEVENLABS_API_KEY and NARRATION_PASSCODE in Supabase.')
  if (want.length < 12) throw new Fail(503, 'not_set_up', 'NARRATION_PASSCODE is too short. Use at least 12 characters.')
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown'
  const since = new Date(Date.now() - 15 * 60_000).toISOString()
  const { count, error } = await sb.from('narration_attempts').select('id', { count: 'exact', head: true }).eq('ip', ip).gte('at', since)
  if (error) throw new Error(error.message)
  if ((count ?? 0) >= 10) throw new Fail(429, 'locked', 'Too many wrong passcodes. Try again in 15 minutes.')
  const got = req.headers.get('x-narration-passcode')?.trim() ?? ''
  let decoded = got
  try { decoded = decodeURIComponent(got) } catch { /* compare as sent */ }
  if ((await sha256(decoded)) !== (await sha256(want))) {
    if (got) {
      await sb.from('narration_attempts').delete().lt('at', since)
      await sb.from('narration_attempts').insert({ ip })
    }
    throw new Fail(401, 'passcode', got ? 'Wrong passcode.' : 'Enter the narration passcode.')
  }
  return apiKey
}

async function eleven(apiKey: string, path: string, init: RequestInit = {}) {
  const r = await fetch(API + path, { ...init, headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json' } })
  if (r.ok) return r
  const text = await r.text()
  let msg = text.slice(0, 200), status = ''
  try { const d = JSON.parse(text).detail; msg = d?.message ?? (typeof d === 'string' ? d : msg); status = d?.status ?? d?.code ?? '' } catch { /* keep raw text */ }
  console.error('elevenlabs', r.status, status, msg)
  // 429 is busy (worth retrying); anything else will fail the same way for every line.
  throw new Fail(r.status === 429 ? 429 : 502, r.status === 429 ? 'busy' : 'elevenlabs', `ElevenLabs: ${msg}`)
}

type Row = { key: string; path: string; dur: number }
async function sign(rows: Row[]) {
  if (!rows.length) return new Map<string, { url: string; dur: number }>()
  const urls = ok(await sb.storage.from('narration').createSignedUrls(rows.map((r) => r.path), URL_TTL))!
  return new Map(rows.flatMap((r, i) => (urls[i]?.signedUrl ? [[r.key, { url: urls[i].signedUrl, dur: r.dur }] as const] : [])))
}

function voiceArgs(b: Record<string, unknown>) {
  const voice = String(b.voice ?? ''), model = String(b.model ?? '')
  if (!/^[A-Za-z0-9]{8,64}$/.test(voice)) throw new Fail(400, 'bad_request', 'Pick a voice first.')
  if (!MODELS.includes(model)) throw new Fail(400, 'bad_request', 'Unknown voice model.')
  return { voice, model }
}
const keyOf = (model: string, voice: string, text: string) => sha256(JSON.stringify([model, voice, text]))

async function voices(apiKey: string) {
  const out: unknown[] = []
  let token = ''
  for (let i = 0; i < 5; i++) {
    const r = await (await eleven(apiKey, `/v2/voices?page_size=100${token ? `&next_page_token=${encodeURIComponent(token)}` : ''}`)).json()
    for (const v of r.voices ?? []) out.push({ id: v.voice_id, name: v.name, category: v.category, preview: v.preview_url ?? null })
    if (!r.has_more || !r.next_page_token) break
    token = r.next_page_token
  }
  return { voices: out }
}

/** Which of these lines already have audio? Never spends credits. */
async function lookup(b: Record<string, unknown>) {
  const { voice, model } = voiceArgs(b)
  const texts = Array.isArray(b.texts) ? b.texts.slice(0, 100).map(String) : []
  const keys = await Promise.all(texts.map((t) => keyOf(model, voice, t)))
  const rows = keys.length ? ok(await sb.from('narration_audio').select('key, path, dur').in('key', keys)) as Row[] : []
  const found = await sign(rows)
  return { audio: keys.map((k) => found.get(k) ?? null) }
}

async function speak(apiKey: string, b: Record<string, unknown>) {
  const { voice, model } = voiceArgs(b)
  const text = String(b.text ?? '').trim()
  if (!text) throw new Fail(400, 'bad_request', 'This line is empty.')
  if (text.length > MAX_CHARS) throw new Fail(400, 'too_long', `This line is over ${MAX_CHARS} characters. Split it into shorter lines.`)
  const key = await keyOf(model, voice, text)
  let row = ok(await sb.from('narration_audio').select('key, path, dur').eq('key', key).maybeSingle()) as Row | null
  if (!row) {
    const r = await eleven(apiKey, `/v1/text-to-speech/${voice}?output_format=mp3_44100_128`, { method: 'POST', body: JSON.stringify({ text, model_id: model }) })
    const audio = new Uint8Array(await r.arrayBuffer())
    if (!audio.length) throw new Fail(502, 'elevenlabs', 'ElevenLabs returned no audio.')
    row = { key, path: `${key}.mp3`, dur: (audio.length * 8) / 128_000 } // constant 128 kbps
    ok(await sb.storage.from('narration').upload(row.path, audio, { contentType: 'audio/mpeg', upsert: true }))
    ok(await sb.from('narration_audio').upsert({ ...row, chars: text.length }))
  }
  const a = (await sign([row])).get(key)
  if (!a) throw new Error('The audio could not be opened.')
  return a
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    if (req.method !== 'POST') throw new Fail(405, 'bad_request', 'Use POST.')
    const apiKey = await authorize(req)
    const b = await req.json().catch(() => ({})) as Record<string, unknown>
    if (b.action === 'voices') return json(await voices(apiKey))
    if (b.action === 'lookup') return json(await lookup(b))
    if (b.action === 'speak') return json(await speak(apiKey, b))
    throw new Fail(400, 'bad_request', 'Unknown action.')
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.message, code: e.code }, e.status)
    console.error(e)
    return json({ error: 'Narration failed on the server.', code: 'server' }, 500)
  }
})
