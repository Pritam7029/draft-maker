// Full backup of Draft Maker into a zip in the private `backups` bucket.
// POST {}                       -> make a backup now (also run daily by pg_cron)
// POST {action:"restore", path} -> put every row and file from that zip back (newer rows are kept; history records what was overwritten)
import { createClient } from 'npm:@supabase/supabase-js@2'
import { unzipSync, zipSync, strToU8, strFromU8 } from 'npm:fflate@0.8.2'

const TABLES = ['team_members', 'scripts', 'comments', 'timelines', 'reference_clips', 'history'] // restore order
const BUCKETS = ['scripts', 'references']
const KEYS: Record<string, string> = { timelines: 'script_id' }
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

async function allRows(table: string) {
  const out: unknown[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from(table).select('*').range(from, from + 999)
    if (error) throw error
    out.push(...data)
    if (data.length < 1000) return out
  }
}

async function listFiles(bucket: string, prefix = ''): Promise<string[]> {
  const { data, error } = await sb.storage.from(bucket).list(prefix, { limit: 1000 })
  if (error) throw error
  const out: string[] = []
  for (const f of data) {
    const p = prefix ? `${prefix}/${f.name}` : f.name
    if (f.id === null) out.push(...(await listFiles(bucket, p))) // folder
    else out.push(p)
  }
  return out
}

async function backup() {
  const files: Record<string, Uint8Array> = {}
  const manifest: Record<string, unknown> = { created_at: new Date().toISOString(), tables: {}, files: {}, skipped: [] }
  for (const t of TABLES) {
    const rows = await allRows(t)
    files[`tables/${t}.json`] = strToU8(JSON.stringify(rows))
    ;(manifest.tables as Record<string, number>)[t] = rows.length
  }
  for (const b of BUCKETS) {
    const paths = await listFiles(b).catch(() => [])
    ;(manifest.files as Record<string, number>)[b] = paths.length
    for (const p of paths) {
      const { data, error } = await sb.storage.from(b).download(p)
      if (error || !data) { (manifest.skipped as string[]).push(`${b}/${p}`); continue }
      if (data.size > 40 * 1024 * 1024) { (manifest.skipped as string[]).push(`${b}/${p} (too large)`); continue }
      files[`storage/${b}/${p}`] = new Uint8Array(await data.arrayBuffer())
    }
  }
  files['manifest.json'] = strToU8(JSON.stringify(manifest, null, 2))
  const zip = zipSync(files, { level: 6 })
  const d = new Date()
  const path = `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/backup-${d.toISOString().replace(/[:.]/g, '-')}.zip`
  const { error } = await sb.storage.from('backups').upload(path, zip, { contentType: 'application/zip' })
  if (error) throw error
  await prune()
  return { path, bytes: zip.length, ...manifest }
}

/** Keep every backup for 90 days; after that keep only the first backup of each month (forever). */
async function prune() {
  const cutoff = Date.now() - 90 * 864e5
  const all = (await listFiles('backups')).sort()
  const firstOfMonth = new Set<string>()
  const seen = new Set<string>()
  for (const p of all) { const m = p.slice(0, 7); if (!seen.has(m)) { seen.add(m); firstOfMonth.add(p) } }
  const old = all.filter((p) => {
    const t = Date.parse(p.replace(/^.*backup-(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d+)Z\.zip$/, '$1T$2:$3:$4.$5Z'))
    return !isNaN(t) && t < cutoff && !firstOfMonth.has(p)
  })
  if (old.length) await sb.storage.from('backups').remove(old)
}

async function restore(path: string) {
  const { data, error } = await sb.storage.from('backups').download(path)
  if (error || !data) throw error ?? new Error('Backup not found')
  const files = unzipSync(new Uint8Array(await data.arrayBuffer()))
  const done: Record<string, number> = {}
  for (const t of TABLES) {
    if (t === 'history') continue // history is append-only; never overwrite it
    const f = files[`tables/${t}.json`]
    if (!f) continue
    const rows = JSON.parse(strFromU8(f)) as unknown[]
    for (let i = 0; i < rows.length; i += 500) {
      const { error } = await sb.from(t).upsert(rows.slice(i, i + 500), { onConflict: KEYS[t] ?? 'id' })
      if (error) throw error
    }
    done[t] = rows.length
  }
  let restoredFiles = 0
  for (const [name, bytes] of Object.entries(files)) {
    const m = name.match(/^storage\/([^/]+)\/(.+)$/)
    if (!m || !BUCKETS.includes(m[1])) continue
    const { error } = await sb.storage.from(m[1]).upload(m[2], bytes, { upsert: true })
    if (!error) restoredFiles++
  }
  return { restored: done, files: restoredFiles }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const body = await req.json().catch(() => ({}))
    if (body.action === 'restore') {
      if (typeof body.path !== 'string' || !body.path.endsWith('.zip')) return json({ error: 'path required' }, 400)
      return json(await restore(body.path))
    }
    return json(await backup())
  } catch (e) {
    return json({ error: (e as Error).message ?? String(e) }, 500)
  }
})
