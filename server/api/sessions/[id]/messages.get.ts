export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  if (!id || !isSessionId(id)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid session id' })
  }

  const rawOffset = getQuery(event).offset ?? '0'
  if (typeof rawOffset !== 'string' || !/^\d+$/.test(rawOffset) || !Number.isSafeInteger(Number(rawOffset))) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid history offset' })
  }
  const offset = Number(rawOffset)

  try {
    const page = await hermesGet<{ data?: HermesMessage[] }>(
      `/api/sessions/${encodeURIComponent(id)}/messages?limit=${HISTORY_PAGE_SIZE}&offset=${offset}&order=latest`
    )
    return historyPage(id, page.data ?? [], offset)
  } catch (err) {
    // A newly created session has no gateway history until its first turn.
    if (offset === 0 && (err as { statusCode?: number }).statusCode === 404) {
      return historyPage(id, [], offset)
    }
    throw err
  }
})
