/* Streams Google Drive videos to <video> elements with Range support.
   /drive-media/<fileId>?k=<apiKey>|t=<oauthToken>&rk=<resourceKey> */
const CHUNK = 8 * 1024 * 1024
const sizes = new Map()
/** File size from Drive's metadata (cached per file). */
async function sizeOf(id, mediaUrl, headers) {
  if (sizes.has(id)) return sizes.get(id)
  const u = new URL(mediaUrl)
  u.searchParams.delete('alt'); u.searchParams.set('fields', 'size')
  const h = new Headers(headers); h.delete('Range')
  try { const j = await (await fetch(u, { headers: h })).json(); if (j.size) sizes.set(id, Number(j.size)) } catch { /* unknown */ }
  return sizes.get(id)
}
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url)
  if (u.origin !== self.location.origin || !u.pathname.startsWith('/drive-media/')) return
  const id = u.pathname.split('/')[2]
  e.respondWith((async () => {
    const t = new URL(`https://www.googleapis.com/drive/v3/files/${id}`)
    t.searchParams.set('alt', 'media')
    t.searchParams.set('supportsAllDrives', 'true')
    const h = new Headers()
    const head = e.request.method === 'HEAD'
    // HEAD: ask for 1 byte instead of downloading the whole file (saves Drive download quota)
    let range = head ? 'bytes=0-0' : e.request.headers.get('range')
    // Drive refuses open-ended downloads of busy public files ("download quota exceeded") but still
    // serves bounded byte ranges, so open-ended requests are answered in 8 MB pieces (206 Partial Content).
    const m = /^bytes=(\d+)-(\d*)$/.exec(range || 'bytes=0-')
    if (m && !head) {
      const start = Number(m[1]), end = m[2] ? Number(m[2]) : Infinity
      // ?c=<MB> asks for smaller pieces (frame grabs only need a little data around each seek)
      const size = Number(u.searchParams.get('c')) > 0 ? Number(u.searchParams.get('c')) * 1024 * 1024 : CHUNK
      range = `bytes=${start}-${Math.min(end, start + size - 1)}`
    }
    if (e.request.destination === 'image') range = null // pictures are loaded whole
    if (range) h.set('Range', range)
    const tok = u.searchParams.get('t'), key = u.searchParams.get('k'), rk = u.searchParams.get('rk')
    if (tok) h.set('Authorization', 'Bearer ' + tok)
    else if (key) t.searchParams.set('key', key)
    if (rk) h.set('X-Goog-Drive-Resource-Keys', `${id}/${rk}`)
    // Drive's quota errors are often transient: retry twice with a short backoff
    let r
    for (let i = 0; ; i++) {
      r = await fetch(t, { headers: h })
      if (r.ok || i >= 2 || (r.status !== 403 && r.status !== 429 && r.status < 500)) break
      await new Promise((ok) => setTimeout(ok, 800 * (i + 1)))
    }
    if (!r.ok) {
      // Pass Google's reason through (e.g. "The download quota for this file has been exceeded.")
      let msg = r.statusText
      try { msg = (await r.json()).error.message } catch { /* keep */ }
      return new Response(msg, { status: r.status, statusText: msg.slice(0, 120).replace(/[^\x20-\x7e]/g, ''), headers: { 'X-Drive-Error': encodeURIComponent(msg) } })
    }
    // Google doesn't expose Content-Range / Content-Length to pages, so rebuild them: without the file size,
    // readers that jump to the end (e.g. MP4s with the index at the end) fail.
    const size = await sizeOf(id, t, h)
    const type = r.headers.get('content-type') || 'video/mp4'
    if (head) {
      r.body?.cancel()
      const hh = new Headers({ 'Accept-Ranges': 'bytes', 'Content-Type': type })
      if (size) hh.set('Content-Length', String(size))
      return new Response(null, { status: 200, headers: hh })
    }
    const m2 = /^bytes=(\d+)-/.exec(range || '')
    if (r.status !== 206 || !m2 || !size) return r
    const buf = await r.arrayBuffer()
    const start = Number(m2[1])
    return new Response(buf, { status: 206, headers: {
      'Accept-Ranges': 'bytes', 'Content-Type': type, 'Content-Length': String(buf.byteLength),
      'Content-Range': `bytes ${start}-${start + buf.byteLength - 1}/${size}`,
    } })
  })())
})
