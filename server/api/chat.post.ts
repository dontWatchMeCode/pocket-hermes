import { createOpenAI } from '@ai-sdk/openai'
import { convertToModelMessages, streamText, type UIMessage } from 'ai'
import { z } from 'zod'

const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/

const bodySchema = z.object({
  // Bound the envelope only; the SDK validates parts.
  messages: z.array(z.record(z.string(), z.unknown())).min(1).max(2000),
  sessionId: z.string().regex(SESSION_ID, 'Invalid session id').optional()
})

/** Streaming proxy: browser <-> /api/chat <-> gateway /v1/chat/completions (AI SDK UI stream). */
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

  // Abort on client disconnect, or the gateway finishes a turn the user stopped.
  const controller = new AbortController()
  let finished = false
  event.node.res.on('close', () => {
    if (!finished) controller.abort()
  })

  const hermes = createOpenAI({
    name: 'hermes',
    baseURL: `${String(config.hermesBaseUrl || 'http://127.0.0.1:8642').replace(/\/+$/, '')}/v1`,
    apiKey: String(config.hermesApiServerKey),
    // The provider's own `headers` option never reaches the request; wrap fetch.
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
    // .chat() forces /v1/chat/completions; /v1/responses ignores the session header.
    model: hermes.chat('hermes-agent'),
    messages: await convertToModelMessages(messages),
    abortSignal: controller.signal,
    onError: ({ error }) => {
      console.error('[hermes] chat turn failed:', error)
      void logError({ source: 'chat', message: error instanceof Error ? error.message : String(error) })
    }
  })

  return result.toUIMessageStreamResponse({
    // Default onError is "An error occurred." — useless in the UI.
    onError: (error) => {
      const message = error instanceof Error ? error.message : String(error)
      return message.slice(0, 300) || 'Chat request failed'
    },
    onFinish: () => {
      finished = true
    }
  })
})
