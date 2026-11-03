const PAGE = 500

/** Rows the chat view must not show: machinery, not conversation. */
const HIDDEN_DISPLAY_KINDS = new Set(['hidden', 'async_delegation_complete'])

function usable(m: HermesMessage): boolean {
  if (m.role !== 'user' && m.role !== 'assistant') return false
  if (typeof m.content !== 'string' || !m.content.trim()) return false
  if (m.display_kind && HIDDEN_DISPLAY_KINDS.has(m.display_kind)) return false
  return true
}

/**
 * Transcript for one session, mapped to the UI message shape the chat page renders.
 *
 * The gateway pages at 500 rows (it clamps larger limits), so a single request
 * silently truncated long conversations to their newest slice. Walk the offsets
 * until a short page arrives, then order by id: pages overlap in no way but the
 * gateway returns each page oldest-first inside a newest-first window.
 */
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  if (!id) {
    throw createError({ statusCode: 400, statusMessage: 'Missing session id' })
  }

  const rows: HermesMessage[] = []
  for (let offset = 0; ; offset += PAGE) {
    let page: { data?: HermesMessage[] }
    try {
      page = await hermesGet<{ data?: HermesMessage[] }>(
        `/api/sessions/${encodeURIComponent(id)}/messages?limit=${PAGE}&offset=${offset}`
      )
    } catch (err) {
      // A session this client created but whose first turn never ran: empty, not an error.
      if (offset === 0 && (err as { statusCode?: number }).statusCode === 404) {
        return { id, messages: [] }
      }
      throw err
    }

    const batch = page.data ?? []
    rows.push(...batch)
    if (batch.length < PAGE) break
    if (offset > 50 * PAGE) break // 25k rows: stop rather than spin on a misbehaving gateway
  }

  const messages = rows
    .filter(usable)
    .sort((a, b) => a.id - b.id)
    .map(m => ({
      id: String(m.id),
      role: m.role as 'user' | 'assistant',
      parts: [{ type: 'text' as const, text: m.content as string }]
    }))

  return { id, messages, truncated: rows.length >= 50 * PAGE }
})
