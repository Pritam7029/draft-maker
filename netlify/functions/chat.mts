import Anthropic from '@anthropic-ai/sdk'

/**
 * AI script assistant. Runs server-side so ANTHROPIC_API_KEY never reaches the browser.
 * Request:  { messages: {role,content}[], script: {title,text}, style?: string, references?: string[] }
 * Response: NDJSON stream of {t:'text',v} | {t:'comment',quote,body} | {t:'error',v} | {t:'done'}
 */

const MODEL = 'claude-opus-5-5'
const MAX_TURNS = 4

const BASE_PROMPT = `You are the in-app script assistant for "Draft Maker", a tool for building rough video drafts (A-roll) for true-crime / documentary style YouTube videos.
You see the script the user has open. Help with pacing, hook strength, clarity, narration flow, factual caution, and visual ideas (what footage or B-roll could sit under each line).
When the user asks you to review, critique, or comment, use the add_comment tool to pin notes directly onto the script. Each comment's "quote" must be copied exactly, character for character, from the script text (a short phrase or one sentence is best). Keep each comment body short and actionable.
In chat, reply briefly. Don't repeat comment text you already pinned; just summarise in a line or two.`

const tools: Anthropic.Beta.BetaTool[] = [
  {
    name: 'add_comment',
    description: 'Pin a comment onto an exact passage of the open script. Use for every concrete suggestion tied to specific text.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        quote: { type: 'string', description: 'Exact text copied verbatim from the script (short phrase or sentence).' },
        body: { type: 'string', description: 'The comment: a concise, actionable note.' },
      },
      required: ['quote', 'body'],
      additionalProperties: false,
    },
  },
]

/** Phase 2 hook: retrieve matching moments from the reference-video index. Returns [] until built. */
async function retrieveReferences(_scriptText: string): Promise<string[]> {
  return []
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim()

export default async (req: Request) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 })
  if (!process.env.ANTHROPIC_API_KEY)
    return Response.json({ error: 'ANTHROPIC_API_KEY is not set on the Netlify site.' }, { status: 500 })

  const { messages = [], script, style = '', references = [] } = (await req.json()) as {
    messages: { role: 'user' | 'assistant'; content: string }[]
    script?: { title: string; text: string }
    style?: string
    references?: string[]
  }
  const scriptText = norm(script?.text ?? '')
  const refs = [...references, ...(await retrieveReferences(scriptText))].filter(Boolean)

  // Stable parts first so they cache; the script (changes often) goes last in the system prompt.
  const system: Anthropic.Beta.BetaTextBlockParam[] = [{ type: 'text', text: BASE_PROMPT }]
  if (style.trim() || refs.length)
    system.push({
      type: 'text',
      text: `<channel_style>\n${style.trim()}\n</channel_style>\n` +
        refs.map((r, i) => `<reference index="${i + 1}">\n${r}\n</reference>`).join('\n'),
      cache_control: { type: 'ephemeral' },
    })
  system.push({
    type: 'text',
    text: `<open_script title="${script?.title ?? 'Untitled'}">\n${script?.text ?? '(no script open)'}\n</open_script>`,
    cache_control: { type: 'ephemeral' },
  })

  const client = new Anthropic()
  const enc = new TextEncoder()
  const body = new ReadableStream({
    async start(ctrl) {
      const send = (o: object) => ctrl.enqueue(enc.encode(JSON.stringify(o) + '\n'))
      const convo: Anthropic.Beta.BetaMessageParam[] = messages.slice(-20).map((m) => ({ role: m.role, content: m.content }))
      try {
        for (let turn = 0; turn < MAX_TURNS; turn++) {
          const stream = client.beta.messages.stream({
            model: MODEL,
            max_tokens: 16000,
            betas: ['server-side-fallback-2026-07-01'],
            fallbacks: 'default',
            output_config: { effort: 'medium' },
            system,
            tools,
            messages: convo,
          })
          stream.on('text', (t) => send({ t: 'text', v: t }))
          const msg = await stream.finalMessage()
          if (msg.stop_reason === 'refusal') { send({ t: 'error', v: 'The assistant declined this request.' }); break }
          if (msg.stop_reason !== 'tool_use') break

          convo.push({ role: 'assistant', content: msg.content })
          const results: Anthropic.Beta.BetaToolResultBlockParam[] = []
          for (const b of msg.content) {
            if (b.type !== 'tool_use') continue
            const { quote, body } = (b.input ?? {}) as { quote?: string; body?: string }
            if (b.name === 'add_comment' && quote && body && scriptText.includes(norm(quote))) {
              send({ t: 'comment', quote, body })
              results.push({ type: 'tool_result', tool_use_id: b.id, content: 'Comment pinned.' })
            } else {
              results.push({ type: 'tool_result', tool_use_id: b.id, is_error: true,
                content: 'Quote not found verbatim in the script. Copy the exact text and try again.' })
            }
          }
          convo.push({ role: 'user', content: results })
        }
      } catch (e) {
        send({ t: 'error', v: e instanceof Anthropic.APIError ? `API error ${e.status}: ${e.message}` : String(e) })
      }
      send({ t: 'done' })
      ctrl.close()
    },
  })
  return new Response(body, { headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' } })
}

export const config = { path: '/api/chat' }
