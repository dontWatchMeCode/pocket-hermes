import { createOpenAI } from '@ai-sdk/openai'
import { convertToModelMessages, streamText, type UIMessage } from 'ai'
import { z } from 'zod'

const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/

const bodySchema = z.object({
  // The AI SDK validates the parts it consumes; we bound the envelope here.
  messages: z.array(z.record(z.string(), z.unknown())).min(1).max(2000),
  sessionId: z.string().regex(SESSION_ID, 'Invalid session id').optional()
})

/**
 * Streaming chat proxy: browser -> this route -> Hermes /v1/chat/completions.
 *
 * The AI SDK UI protocol is preserved, so the client keeps the stock useChat
 * composable. History lives on the gateway: with a sessionId, X-Hermes-Session-Id
 * makes it read the transcript from state.db and ignore the replayed array.
 */
export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)

  if (!config.hermesApiServerKey) {
    throw createError({
      statusCode: 500,
      statusMessage: 'NUXT_HERMES_API_SERVER_KEY is not set on the server'
    })
  }

  const parsed = bodySchema.safeParse(await readBody(event))
  if (!parsed.success) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Invalid chat payload',
      data: { issues: parsed.error.issues.map(issue => issue.message) }
    })
  }

  const { sessionId } = parsed.data
  const messages = parsed.data.messages as unknown as UIMessage[]

  // Closing the SSE response means the user stopped the turn (or navigated).
  // Aborting the request is what actually cancels the agent on the gateway: the
  // browser closing its socket alone leaves the run alive, and the "stopped"
  // answer then reappears in full on reload.
  const controller = new AbortController()
  let finished = false
  event.node.res.on('close', () => {
    if (!finished) controller.abort()
  })

  const hermes = createOpenAI({
    name: 'hermes',
    baseURL: `${String(config.hermesBaseUrl || 'http://127.0.0.1:8642').replace(/\/+$/, '')}/v1`,
    apiKey: String(config.hermesApiServerKey),
    // Neither streamText's `headers` nor the provider's own `headers` option
    // survives to the request; wrapping fetch is the deterministic way to pin
    // X-Hermes-Session-Id on every call.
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
    // where the gateway ignores X-Hermes-Session-Id and mints a new session id
    // every turn (transcripts then vanish).
    model: hermes.chat('hermes-agent'),
    messages: await convertToModelMessages(messages),
    abortSignal: controller.signal,
    onError: ({ error }) => {
      console.error('[hermes] chat turn failed:', error)
    }
  })

  return result.toUIMessageStreamResponse({
    // Without this the client sees the literal string "An error occurred."
    // and nothing is diagnosable from the UI.
    onError: (error) => {
      const message = error instanceof Error ? error.message : String(error)
      return message.slice(0, 300) || 'Chat request failed'
    },
    onFinish: () => {
      finished = true
    }
  })
})
