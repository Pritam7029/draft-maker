/* Streams Google Drive videos to <video> elements with Range support.
   /drive-media/<fileId>?k=<apiKey>|t=<oauthToken>&rk=<resourceKey> */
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
    const range = e.request.headers.get('range')
    if (range) h.set('Range', range)
    const tok = u.searchParams.get('t'), key = u.searchParams.get('k'), rk = u.searchParams.get('rk')
    if (tok) h.set('Authorization', 'Bearer ' + tok)
    else if (key) t.searchParams.set('key', key)
    if (rk) h.set('X-Goog-Drive-Resource-Keys', `${id}/${rk}`)
    return fetch(t, { headers: h })
  })())
})
