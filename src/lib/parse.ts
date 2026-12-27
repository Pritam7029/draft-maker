import mammoth from 'mammoth'
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const textToHtml = (text: string) =>
  text
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`)
    .join('')

async function pdfToText(buf: ArrayBuffer) {
  const doc = await pdfjs.getDocument({ data: buf }).promise
  const pages: string[] = []
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i)
    const content = await page.getTextContent()
    let out = ''
    let lastY: number | null = null
    for (const item of content.items as any[]) {
      if (!('str' in item)) continue
      const y = item.transform[5]
      if (lastY !== null && Math.abs(y - lastY) > 1) {
        out += Math.abs(y - lastY) > (item.height || 10) * 1.8 ? '\n\n' : '\n'
      }
      out += item.str
      lastY = y
    }
    pages.push(out)
  }
  return pages.join('\n\n')
}

/** Convert an uploaded script file into editor HTML. */
export async function parseScriptFile(file: File): Promise<string> {
  const name = file.name.toLowerCase()
  const buf = await file.arrayBuffer()
  if (name.endsWith('.docx')) {
    const { value } = await mammoth.convertToHtml({ arrayBuffer: buf })
    return value
  }
  if (name.endsWith('.pdf')) return textToHtml(await pdfToText(buf))
  if (name.endsWith('.txt') || file.type.startsWith('text/'))
    return textToHtml(new TextDecoder().decode(buf).replace(/\r?\n/g, '\n\n')) // every line is its own block
  throw new Error('Unsupported file. Use DOCX, PDF or TXT.')
}
