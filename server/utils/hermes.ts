/**
 * Server-side helpers for talking to the Hermes gateway.
 * The API key lives only in runtimeConfig (NUXT_HERMES_API_SERVER_KEY) and is
 * never exposed to the client: no server/api/* value is serialized by Nuxt.
 */

export interface HermesSession {
  id: string
  title: string | null
  source: string
  message_count: number
  last_activity_at: number | null
  started_at: number | null
}

export interface HermesMessage {
  id: number
  role: 'user' | 'assistant' | 'system' | 'tool'
  content: string | null
  tool_name: string | null
  reasoning_content: string | null
  timestamp: number
}

function baseUrl(): string {
  return (useRuntimeConfig().hermesBaseUrl || 'http://127.0.0.1:8642').replace(/\/+$/, '')
}

export function hermesHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const key = useRuntimeConfig().hermesApiServerKey as string
  if (!key) {
    throw createError({
      statusCode: 500,
      statusMessage: 'NUXT_HERMES_API_SERVER_KEY is not set on the server'
    })
  }
  return { Authorization: `Bearer ${key}`, ...extra }
}

/** GET against the gateway, throwing an HTTP error the client can display. */
export async function hermesGet<T>(path: string): Promise<T> {
  try {
    return (await $fetch(`${baseUrl()}${path}`, { headers: hermesHeaders() })) as T
  } catch (err) {
    const status = (err as { statusCode?: number }).statusCode ?? 502
    throw createError({
      statusCode: status,
      statusMessage: `Gateway request failed: ${path}`,
      data: { path, cause: String((err as Error).message ?? err) }
    })
  }
}
