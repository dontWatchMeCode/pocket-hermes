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
  /** Epoch seconds of the last turn. The gateway returns this, not last_activity_at. */
  last_active: number | null
  started_at: number | null
}

export interface HermesMessage {
  id: number
  role: 'user' | 'assistant' | 'system' | 'tool'
  content: string | null
  tool_name: string | null
  display_kind: string | null
  reasoning_content: string | null
  timestamp: number
}

interface GatewayConfig {
  baseUrl: string
  apiKey: string
}

function gatewayConfig(): GatewayConfig {
  const config = useRuntimeConfig()
  const apiKey = String(config.hermesApiServerKey ?? '')
  if (!apiKey) {
    throw createError({
      statusCode: 500,
      statusMessage: 'NUXT_HERMES_API_SERVER_KEY is not set on the server'
    })
  }
  return {
    baseUrl: String(config.hermesBaseUrl || 'http://127.0.0.1:8642').replace(/\/+$/, ''),
    apiKey
  }
}

export function hermesHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { Authorization: `Bearer ${gatewayConfig().apiKey}`, ...extra }
}

/** GET against the gateway, throwing an HTTP error the client can display. */
export async function hermesGet<T>(path: string): Promise<T> {
  const { baseUrl } = gatewayConfig()
  try {
    return (await $fetch(`${baseUrl}${path}`, {
      headers: hermesHeaders(),
      timeout: 20_000
    })) as T
  } catch (err) {
    const status = (err as { statusCode?: number }).statusCode ?? 502
    // The upstream URL and ofetch's message stay in the server log: they name
    // internal topology, and the browser only needs to know the gateway failed.
    // A 404 is an expected answer (unknown session), not an incident.
    if (status !== 404) console.error(`[hermes] GET ${path} failed:`, err)
    throw createError({
      statusCode: status >= 400 && status < 600 ? status : 502,
      statusMessage: 'Gateway request failed'
    })
  }
}
