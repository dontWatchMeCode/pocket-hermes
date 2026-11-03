// Gateway helpers. The key is server-only runtimeConfig — never send it to the client.

export interface HermesSession {
  id: string
  title: string | null
  source: string
  message_count: number
  /** Epoch seconds of the last turn. */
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
  tool_call_id?: string | null
  tool_calls?: Array<{ id?: string, call_id?: string, function?: { name?: string, arguments?: unknown } }> | null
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

export async function hermesGet<T>(path: string): Promise<T> {
  const { baseUrl } = gatewayConfig()
  try {
    const response = await fetch(`${baseUrl}${path}`, {
      headers: hermesHeaders(),
      signal: AbortSignal.timeout(20_000)
    })
    if (!response.ok) throw Object.assign(new Error('Gateway request failed'), { statusCode: response.status })
    return await response.json() as T
  } catch (err) {
    const status = (err as { statusCode?: number }).statusCode ?? 502
    // Keep the upstream URL in the log; a 404 is an expected answer, not an incident.
    if (status !== 404) {
      console.error(`[hermes] GET ${path} failed:`, err)
      void logError({ source: 'gateway', path, status, message: (err as Error).message })
    }
    throw createError({
      statusCode: status >= 400 && status < 600 ? status : 502,
      statusMessage: 'Gateway request failed'
    })
  }
}
