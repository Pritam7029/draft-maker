// Finds the picture a web page is about. No network access here, so it can be tested on its own.
const decode = (s: string) => s.replace(/&(amp|quot|#0?39|#x27|lt|gt);/gi, (_, e) => ({ amp: '&', quot: '"', lt: '<', gt: '>' } as Record<string, string>)[e.toLowerCase()] ?? "'")
const attrs = (tag: string) => new Map([...tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((m) => [m[1].toLowerCase(), decode(m[2] ?? m[3])]))
const same = (a: string, b: string) => { const n = (x: string) => x.replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '').replace(/\/+$/, ''); return n(a) === n(b) }

/** The sharpest version listed in an <img> tag. */
function biggest(a: Map<string, string>): string | undefined {
  const set = (a.get('srcset') ?? a.get('data-srcset') ?? '').split(/,\s+/).map((x) => x.trim().split(/\s+/)).filter((x) => x[0])
  const size = (x: string[]) => parseFloat(x[1] ?? '1') || 1
  return set.sort((x, y) => size(y) - size(x))[0]?.[0] ?? a.get('data-src') ?? a.get('src')
}

/** `sure` is false when the page only says "this is my main picture", which may not be the one meant. */
export function findImage(html: string, page: string): { url: string; sure: boolean } | null {
  const abs = (u: string | undefined, sure: boolean) => {
    try { const x = new URL(u!, page); return /^https?:$/.test(x.protocol) ? { url: x.href, sure } : null } catch { return null }
  }
  // share.google and Google Images: the page title names the picture
  const g = new URL(page)
  if (/(^|\.)google\.[a-z.]+$|^share\.google$/.test(g.hostname)) {
    const direct = g.searchParams.get('imgurl')
    if (direct) return abs(direct, true)
    const t = html.match(/<title>Google Image Result for (https?:[^<]+)<\/title>/i)
    if (t) return abs(decode(t[1].trim()), true)
    return null
  }
  // Photo galleries: the slide that carries this page's own address
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    const a = attrs(m[0])
    if ([...a].some(([k, v]) => k !== 'src' && /^https?:/.test(v) && same(v, page))) { const r = abs(biggest(a), true); if (r) return r }
  }
  for (const name of ['og:image:secure_url', 'og:image', 'twitter:image']) {
    for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
      const a = attrs(m[0])
      if ((a.get('property') ?? a.get('name')) === name && a.get('content')) { const r = abs(a.get('content'), false); if (r) return r }
    }
  }
  return null
}

/** Picture type from the file's first bytes. SVG is left out on purpose: it can carry scripts. */
export function imageType(b: Uint8Array): { mime: string; ext: string } | null {
  const s = String.fromCharCode(...b.subarray(0, 16))
  if (b[0] === 0xff && b[1] === 0xd8) return { mime: 'image/jpeg', ext: 'jpg' }
  if (s.startsWith('\x89PNG')) return { mime: 'image/png', ext: 'png' }
  if (s.startsWith('GIF8')) return { mime: 'image/gif', ext: 'gif' }
  if (s.startsWith('RIFF') && s.slice(8, 12) === 'WEBP') return { mime: 'image/webp', ext: 'webp' }
  if (/^ftypavi[fs]/.test(s.slice(4))) return { mime: 'image/avif', ext: 'avif' }
  return null
}

/** Only ordinary web addresses: no IP numbers, local names, ports or logins. */
export function allowed(raw: string): URL | null {
  try {
    const u = new URL(raw)
    if (!/^https?:$/.test(u.protocol) || u.port || u.username || u.password) return null
    if (!/^([a-z0-9_-]+\.)+[a-z][a-z0-9-]*[a-z]$/i.test(u.hostname) || /\.(local|localhost|internal|home|lan|arpa)$/i.test(u.hostname)) return null
    return u
  } catch { return null }
}

export function nameFrom(url: string, ext: string): string {
  const last = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[^\p{L}\p{N} _-]+/gu, ' ').trim()
  return /\p{L}/u.test(last) ? `${last.slice(0, 60)}.${ext}` : ''
}
