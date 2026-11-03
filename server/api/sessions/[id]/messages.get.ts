/**
 * Transcript for one session, mapped to the UI message shape the chat page renders.
 * A session the gateway has not stored yet (a chat created in this client whose
 * first turn has not run) answers 404: that is an empty transcript, not an error.
 */
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  if (!id) {
    throw createError({ statusCode: 400, statusMessage: 'Missing session id' })
  }

  let payload: { data?: HermesMessage[] }
  try {
    payload = await hermesGet<{ data?: HermesMessage[] }>(
      `/api/sessions/${encodeURIComponent(id)}/messages`
    )
  } catch (err) {
    if ((err as { statusCode?: number }).statusCode === 404) {
      return { id, messages: [] }
    }
    throw err
  }

  const messages = (payload.data ?? [])
    .filter(m => (m.role === 'user' || m.role === 'assistant') && m.content && m.content.trim())
    .map(m => ({
      id: String(m.id),
      role: m.role as 'user' | 'assistant',
      parts: [{ type: 'text' as const, text: m.content as string }]
    }))

  return { id, messages }
})
