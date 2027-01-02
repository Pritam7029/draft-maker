// Saves a copy of a picture that a script links to, so it can sit on the timeline.
// POST { script_id, url }. The link may be the picture itself or a page that shows it (share.google, a photo gallery).
// Only links that are in the saved script are opened. Copies go to the public `references` bucket.
// Deploy with JWT verification off: the site has no login, and the check above limits what it opens.
import { createClient } from 'npm:@supabase/supabase-js@2'
import { allowed, findImage, imageType, nameFrom } from './find.ts'

const MAX_IMAGE = 20 * 1024 * 1024, MAX_PAGE = 4 * 1024 * 1024
const BUCKET = 'references', DIR = 'script-images'
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' }
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })

class Fail extends Error {}

async function open(start: string): Promise<{ url: string; body: Uint8Array; html: boolean }> {
  let url = start
  const signal = AbortSignal.timeout(20_000)
  for (let hop = 0; hop < 8; hop++) {
    if (!allowed(url)) throw new Fail('This link can’t be opened.')
    const r = await fetch(url, { redirect: 'manual', signal, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; DraftMaker/1.0)', Accept: 'image/avif,image/webp,image/*,text/html;q=0.9,*/*;q=0.5' } })
    const next = r.status >= 300 && r.status < 400 && r.headers.get('location')
    if (next) { await r.body?.cancel(); url = new URL(next, url).href; continue }
    if (!r.ok) { await r.body?.cancel(); throw new Fail(`The website refused to share it (error ${r.status}).`) }
    const html = /html/i.test(r.headers.get('content-type') ?? '')
    const max = html ? MAX_PAGE : MAX_IMAGE, parts: Uint8Array[] = []
    let size = 0
    for await (const p of r.body!) { size += p.length; if (size > max) throw new Fail('The file is too large.'); parts.push(p) }
    const body = new Uint8Array(size)
    let at = 0
    for (const p of parts) { body.set(p, at); at += p.length }
    return { url, body, html }
  }
  throw new Fail('This link keeps redirecting.')
}

async function grab(scriptId: string, link: string) {
  const { data: s, error } = await sb.from('scripts').select('html').eq('id', scriptId).maybeSingle()
  if (error) throw new Error(error.message)
  const text = (s?.html ?? '').replaceAll('&amp;', '&')
  if (!text.includes(link) && !text.includes(encodeURIComponent(link))) throw new Fail('This link is not in the saved script.')

  const key = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(link)))].slice(0, 16).map((x) => x.toString(16).padStart(2, '0')).join('')
  const files = sb.storage.from(BUCKET)
  const done = (path: string) => {
    const [, sure, name] = path.split('/').pop()!.match(/^[0-9a-f]+-([sm])-?(.*)$/)!
    return { url: files.getPublicUrl(path).data.publicUrl, name: /\./.test(name) ? name : '', sure: sure === 's' }
  }
  const have = await files.list(DIR, { search: key, limit: 1 })
  if (have.data?.[0]) return done(`${DIR}/${have.data[0].name}`)

  let got = await open(link), sure = true
  if (got.html) {
    const hit = findImage(new TextDecoder().decode(got.body), got.url)
    if (!hit) throw new Fail('No picture found on that page.')
    sure = hit.sure
    got = await open(hit.url)
  }
  const type = imageType(got.body)
  if (!type) throw new Fail('That link doesn’t lead to a picture.')
  const name = nameFrom(got.url, type.ext).replace(/[^\w.-]+/g, '-')
  const path = `${DIR}/${key}-${sure ? 's' : 'm'}-${name || type.ext}`
  const up = await files.upload(path, got.body, { contentType: type.mime, upsert: true })
  if (up.error) throw new Error(up.error.message)
  return done(path)
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    if (req.method !== 'POST') throw new Fail('Use POST.')
    const b = await req.json().catch(() => ({}))
    if (!/^[0-9a-f-]{36}$/i.test(String(b.script_id)) || typeof b.url !== 'string' || b.url.length > 3000) throw new Fail('Bad request.')
    return json(await grab(b.script_id, b.url))
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.message })
    if ((e as Error)?.name === 'TimeoutError') return json({ error: 'The website took too long to answer.' })
    console.error(e)
    return json({ error: 'The picture could not be saved.' })
  }
})
