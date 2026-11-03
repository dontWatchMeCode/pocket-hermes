import { createOpenAI } from '@ai-sdk/openai'
import { convertToModelMessages, streamText, type UIMessage } from 'ai'
import { z } from 'zod'

/**
 * Streaming chat proxy: browser -> this route -> Hermes /v1/chat/completions.
 *
 * The AI SDK UI protocol is preserved (toUIMessageStreamResponse), so the client
 * keeps the stock useChat composable. History lives on the gateway: when a
 * sessionId is present, X-Hermes-Session-Id makes the gateway read the
 * transcript from state.db and ignore the replayed messages array.
 */
export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  // h3 1.x wants a validator *function*; a zod schema object is not callable.
  const schema = z.object({
    // UIMessage shape is validated by the AI SDK itself.
    messages: z.array(z.any()).min(1),
    sessionId: z.string().min(1).optional()
  })
  const body = await readBody(event)
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Invalid chat payload',
      data: { issues: parsed.error.issues.map(issue => issue.message) }
    })
  }
  const { sessionId } = parsed.data
  const messages = parsed.data.messages as UIMessage[]

  if (!config.hermesApiServerKey) {
    throw createError({
      statusCode: 500,
      statusMessage: 'NUXT_HERMES_API_SERVER_KEY is not set on the server'
    })
  }

  const hermes = createOpenAI({
    name: 'hermes',
    baseURL: `${String(config.hermesBaseUrl).replace(/\/+$/, '')}/v1`,
    apiKey: String(config.hermesApiServerKey),
    // Neither streamText's `headers` nor the provider's own `headers` option
    // survived to the request here; wrapping fetch is the deterministic way to
    // pin X-Hermes-Session-Id on every call. Without it the gateway mints a new
    // session id per turn and the transcript is never found again.
    fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
      fetch(input, {
        ...init,
        headers: {
          ...(init?.headers as Record<string, string> | undefined),
          ...(sessionId ? { 'X-Hermes-Session-Id': sessionId } : {})
        }
      })) as typeof fetch
  })

  const result = streamText({
    // .chat() pins /v1/chat/completions: the provider defaults to /v1/responses,
    // where the gateway does not honour X-Hermes-Session-Id and mints its own
    // session id every turn.
    model: hermes.chat('hermes-agent'),
    messages: await convertToModelMessages(messages)
  })

  return result.toUIMessageStreamResponse()
})
