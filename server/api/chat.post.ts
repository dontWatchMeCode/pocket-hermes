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
    apiKey: String(config.hermesApiServerKey)
  })

  const result = streamText({
    model: hermes('hermes-agent'),
    messages: await convertToModelMessages(messages),
    headers: sessionId ? { 'X-Hermes-Session-Id': sessionId } : {}
  })

  return result.toUIMessageStreamResponse()
})
