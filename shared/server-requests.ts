interface Request {
  id: string
  params: { session_id?: unknown }
}

/**
 * The chat a request blocks: this one (its stored id or attached runtime), another one, or not
 * known yet because the resume that names the runtime has not answered.
 */
export function requestOwner(request: Request, storedId: string, runtimeId: string | undefined): 'own' | 'foreign' | 'unknown' {
  const session = String(request.params.session_id ?? '')
  if (session === storedId || (runtimeId && session === runtimeId)) return 'own'
  return runtimeId ? 'foreign' : 'unknown'
}

/** Requests held until the runtime was known, split into this chat's and the ones to decline. */
export function claimRequests<T extends Request>(held: T[], storedId: string, runtimeId: string): { own: T[], foreign: T[] } {
  const own = held.filter(request => requestOwner(request, storedId, runtimeId) === 'own')
  return { own, foreign: held.filter(request => !own.includes(request)) }
}

/** Add or replace by id: a request replayed after a reconnect keeps a single card. */
export function withRequests<T extends Request>(current: T[], added: T[]): T[] {
  const ids = new Set(added.map(request => request.id))
  return [...current.filter(request => !ids.has(request.id)), ...added]
}

/**
 * Request ids an `approval.cancelled` broadcast withdraws from this chat: none unless its
 * payload names this chat's stored session or attached runtime.
 */
/**
 * Request ids an `approval.cancelled` broadcast withdraws from this chat: none unless its
 * payload names this chat's stored session or attached runtime.
 */
function ownedBroadcast(value: { session_id?: unknown, stored_session_id?: unknown }, storedId: string, runtimeId: string | undefined): boolean {
  return value.stored_session_id === storedId || (runtimeId !== undefined && value.session_id === runtimeId)
}

export function cancelledRequests(payload: unknown, storedId: string, runtimeId: string | undefined): Set<string> {
  const value = (payload ?? {}) as { session_id?: unknown, stored_session_id?: unknown, request_ids?: unknown }
  if (!ownedBroadcast(value, storedId, runtimeId) || !Array.isArray(value.request_ids)) return new Set()
  return new Set(value.request_ids.filter((id): id is string => typeof id === 'string'))
}

/**
 * Whether an `approval.cancelled` broadcast names this chat but plainly lists no ids (an
 * older emitter's shape): every prompt card held for it was withdrawn with the broadcast, not
 * just ones it named. A malformed value is not that signal, so it is ignored.
 */
export function cancelledAllPrompts(payload: unknown, storedId: string, runtimeId: string | undefined): boolean {
  const value = (payload ?? {}) as { session_id?: unknown, stored_session_id?: unknown, request_ids?: unknown }
  return ownedBroadcast(value, storedId, runtimeId) && !('request_ids' in value)
}
