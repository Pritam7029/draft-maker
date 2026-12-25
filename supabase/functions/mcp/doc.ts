// Edits script HTML (TipTap output) on the server while keeping comment anchors
// (<span data-comment-id>) in place. Paragraph numbers are 1-based top-level blocks.
import { parseHTML } from 'npm:linkedom@0.18.15'

// deno-lint-ignore no-explicit-any
type El = any

const ALLOWED = new Set(['p', 'h1', 'h2', 'h3', 'ul', 'ol', 'li', 'strong', 'em', 'u', 's', 'mark', 'code', 'blockquote', 'br', 'hr'])
const BLOCKS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'blockquote', 'hr', 'pre'])
const RENAME: Record<string, string> = { b: 'strong', i: 'em', h4: 'h3', h5: 'h3', h6: 'h3', div: 'p' }
const DROP = new Set(['script', 'style', 'iframe', 'object', 'template', 'svg', 'head', 'title', 'noscript'])

const tag = (n: El): string => (n.nodeType === 1 ? n.localName.toLowerCase() : '')
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const load = (html: string): El => {
  // deno-lint-ignore no-explicit-any
  const body = (parseHTML(`<!doctype html><html><body>${html}</body></html>`) as any).document.body
  body.normalize() // the parser splits text at entities like &amp;
  return body
}

/** Clean HTML (or plain text) written by Claude: known tags only, no attributes, blocks at the top level. */
export function cleanContent(content: string): string {
  if (!/<\/?[a-z][^>]*>/i.test(content))
    return content.replace(/\r\n/g, '\n').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)
      .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('')
  const inner = (n: El): string => [...n.childNodes].map(render).join('')
  const render = (n: El): string => {
    if (n.nodeType === 3) return escapeHtml(n.data)
    if (n.nodeType !== 1) return ''
    const t = RENAME[tag(n)] ?? tag(n)
    if (DROP.has(t)) return ''
    if (t === 'br' || t === 'hr') return `<${t}>`
    return ALLOWED.has(t) ? `<${t}>${inner(n)}</${t}>` : inner(n)
  }
  let out = '', loose = ''
  const flush = () => { if (loose.trim()) out += `<p>${loose.trim()}</p>`; loose = '' }
  for (const n of [...load(content).childNodes]) {
    const html = render(n)
    if (BLOCKS.has(RENAME[tag(n)] ?? tag(n))) { flush(); out += html } else loose += html
  }
  flush()
  return out
}

type Hit = { spans: { node: El; from: number; to: number }[]; blocks: Set<El>; text: string }

/** Every place `quote` appears, ignoring differences in whitespace. Formatting may change inside it. */
function findAll(root: El, quote: string): Hit[] {
  let text = ''
  const at: ({ node: El; i: number; block: El } | null)[] = []
  const gap = () => { if (text && !text.endsWith('\n')) { text += '\n'; at.push(null) } }
  const walk = (n: El, block: El) => {
    if (n.nodeType === 3) { for (let i = 0; i < n.data.length; i++) { text += n.data[i]; at.push({ node: n, i, block }) } return }
    if (n.nodeType !== 1) return
    const t = tag(n)
    if (t === 'br') return gap()
    const isBlock = BLOCKS.has(t) || t === 'li'
    if (isBlock) gap()
    for (const c of [...n.childNodes]) walk(c, isBlock ? n : block)
    if (isBlock) gap()
  }
  walk(root, root)
  const words = quote.trim().split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  if (!words.length) return []
  return [...text.matchAll(new RegExp(words.join('\\s+'), 'g'))].map((m) => {
    const hit: Hit = { spans: [], blocks: new Set(), text: m[0].replace(/\s+/g, ' ') }
    for (let k = m.index; k < m.index + m[0].length; k++) {
      const a = at[k]
      if (!a) continue
      const last = hit.spans[hit.spans.length - 1]
      if (last && last.node === a.node && last.to === a.i) last.to = a.i + 1
      else hit.spans.push({ node: a.node, from: a.i, to: a.i + 1 })
      hit.blocks.add(a.block)
    }
    return hit
  })
}

function only(hits: Hit[], quote: string): Hit {
  const q = quote.length > 80 ? quote.slice(0, 80) + '…' : quote
  if (!hits.length) throw new Error(`Text not found in the script: "${q}". Copy it exactly from read_script.`)
  if (hits.length > 1) throw new Error(`"${q}" appears ${hits.length} times. Include more of the surrounding words so it matches once.`)
  return hits[0]
}

function mark(root: El, hit: Hit, id: string) {
  for (const { node, from, to } of hit.spans) {
    const span = root.ownerDocument.createElement('span')
    span.setAttribute('data-comment-id', id)
    span.setAttribute('class', 'comment-mark')
    span.textContent = node.data.slice(from, to)
    const after = node.data.slice(to)
    const parent = node.parentNode, next = node.nextSibling
    node.data = node.data.slice(0, from)
    parent.insertBefore(span, next)
    if (after) parent.insertBefore(root.ownerDocument.createTextNode(after), next)
    if (!node.data) parent.removeChild(node)
  }
}

/** Anchor a comment to the one place `quote` appears. */
export function anchorComment(html: string, quote: string, id: string): { html: string; quote: string } {
  const root = load(html)
  const hit = only(findAll(root, quote), quote)
  mark(root, hit, id)
  return { html: root.innerHTML, quote: hit.text }
}

export const anchoredIds = (html: string): Set<string> =>
  new Set([...load(html).querySelectorAll('[data-comment-id]')].map((e: El) => e.getAttribute('data-comment-id')))

/** Put back comment anchors an edit removed, where the commented words still appear exactly once. */
export function reanchor(html: string, comments: { id: string; quote: string }[]): string {
  const root = load(html)
  for (const c of comments) {
    const hits = findAll(root, c.quote)
    if (hits.length === 1) mark(root, hits[0], c.id)
  }
  return root.innerHTML
}

export type Edit =
  | { type: 'replace_text'; find: string; replace: string }
  | { type: 'replace_paragraphs'; from: number; to: number; content: string }
  | { type: 'insert_after'; paragraph: number; content: string }
  | { type: 'delete_paragraphs'; from: number; to: number }

/** Apply edits in order. Paragraph numbers always mean the numbers in the version that was read. */
export function applyEdits(html: string, edits: Edit[]): string {
  const root = load(html)
  const blocks: El[] = [...root.children]
  const removed = new Set<El>()
  const lastAfter = new Map<El, El>() // keeps several inserts at the same spot in order
  const pick = (from: number, to: number) => {
    if (from < 1 || to < from || to > blocks.length) throw new Error(`Paragraphs ${from}-${to} don't exist. The script has ${blocks.length}.`)
    const list = blocks.slice(from - 1, to)
    if (list.some((b) => removed.has(b))) throw new Error(`Paragraphs ${from}-${to} overlap with another edit in this call.`)
    return list
  }
  const nodes = (content: string): El[] => [...load(cleanContent(content)).childNodes].map((n: El) => root.ownerDocument.importNode(n, true))

  for (const e of edits) {
    if (e.type === 'replace_text') {
      const hit = only(findAll(root, e.find), e.find)
      if (hit.blocks.size > 1) throw new Error('replace_text works inside one paragraph. Use replace_paragraphs for longer passages.')
      hit.spans.forEach(({ node, from, to }, i) => {
        node.data = node.data.slice(0, from) + (i ? '' : e.replace.replace(/\s*\n\s*/g, ' ')) + node.data.slice(to)
      })
      // Drop formatting left with nothing inside it
      for (const { node } of hit.spans) {
        let n = node
        while (n && n !== root && !BLOCKS.has(tag(n)) && tag(n) !== 'li' && !n.textContent && !n.querySelector?.('br')) {
          const p = n.parentNode
          p?.removeChild(n)
          n = p
        }
      }
    } else if (e.type === 'insert_after') {
      const fresh = nodes(e.content)
      if (e.paragraph === 0) {
        const prev = lastAfter.get(root)
        const ref = prev ? prev.nextSibling : root.firstChild
        for (const n of fresh) root.insertBefore(n, ref)
        if (fresh.length) lastAfter.set(root, fresh[fresh.length - 1])
      } else {
        const [b] = pick(e.paragraph, e.paragraph)
        const ref = (lastAfter.get(b) ?? b).nextSibling
        for (const n of fresh) root.insertBefore(n, ref)
        if (fresh.length) lastAfter.set(b, fresh[fresh.length - 1])
      }
    } else {
      const list = pick(e.from, e.to)
      if (e.type === 'replace_paragraphs') for (const n of nodes(e.content)) root.insertBefore(n, list[0])
      for (const b of list) { root.removeChild(b); removed.add(b) }
    }
  }
  return root.innerHTML || '<p></p>'
}

/** Numbered view of the script for Claude: simple formatting tags kept, comment anchors hidden. */
export function readable(html: string): string[] {
  return [...load(html).children].map((b: El, i) => `[${i + 1}] ${cleanContent(b.outerHTML) || '(not text)'}`)
}

export const plainText = (html: string): string => load(html.replace(/<\/(p|h\d|li|blockquote)>|<br\s*\/?>/g, '$& ')).textContent.replace(/\s+/g, ' ').trim()
