import type { HermesSession } from './hermes.ts'
import { pinTarget, type PinRowIdentity } from '../../shared/pins.ts'
import { pageOffset, pageSize, SESSION_PAGE_SIZE } from '../../shared/session-page.ts'
import { isSessionId } from './session-id.ts'

/**
 * A list row as the dashboard answers it. The lineage fields exist only on a gateway that
 * projects compression roots to their live tips (`persistence/sqlite/conversation/_store/
 * session_list.py`); an older one omits them, so every read here tolerates their absence.
 */
export interface HermesListRow extends HermesSession {
  end_reason?: string | null
  last_activity_at?: number | null
  /** Root id of the compression chain, on a projected root. */
  _lineage_root_id?: string
  /** Every id in the chain, root first and live tip last. */
  _lineage_ids?: string[]
  continuation_kind?: string
}

/** One read of a source list; `total` is the count before `limit`/`offset`. */
export interface SessionListPage {
  sessions?: HermesListRow[]
  total?: number
}

export interface SidebarSession extends PinRowIdentity {
  id: string
  title: string
  updatedAt: number
}

export interface SidebarResult {
  sessions: SidebarSession[]
  hasMore: boolean
}

/** Detail reads for pins outside the loaded page, a few at a time. */
const BACKFILL_CONCURRENCY = 4

const LIST_SOURCES = [
  // Use the web app's DB filters before LIMIT. Empty cron runs must never crowd
  // real chats out of the result window, however many scheduler runs exist.
  'exclude_sources=cron&min_messages=0',
  'source=cron&min_messages=1'
]

/** One upstream read per source; `unknown` covers both list pages and detail rows. */
export interface SidebarReader {
  /** `GET /api/sessions` for one source. */
  list: (query: string) => Promise<SessionListPage>
  /** `GET /api/sessions/{id}`; null on a 404 (a deleted chat). */
  detail: (id: string) => Promise<HermesListRow | null>
  /** `GET /api/sessions/{id}/latest-descendant`; the chain root…tip of a compressed chat. */
  lineage: (id: string) => Promise<string[] | null>
}

export interface SidebarOptions {
  reader: SidebarReader
  /** Stored pins, including pins on an id that now sits inside a compression lineage. */
  pins?: readonly string[]
  /** Rows to skip per source; the "Load more" cursor. */
  offset?: number
  /** Rows per source, 1…{@link SESSION_PAGE_SIZE}. */
  limit?: number
}

/** Empty scheduler runs are not conversations; keep empty interactive drafts. */
export function toSidebarSession(row: HermesListRow): SidebarSession | null {
  if (!row?.id) return null
  if (row.source === 'cron' && row.message_count === 0) return null
  const summary: SidebarSession = {
    id: row.id,
    title: row.title?.trim() || 'Untitled',
    updatedAt: (row.last_active ?? row.last_activity_at ?? row.started_at ?? 0) * 1000
  }
  const lineage = Array.isArray(row._lineage_ids)
    ? row._lineage_ids.filter((id): id is string => isSessionId(id))
    : []
  if (typeof row._lineage_root_id === 'string' && isSessionId(row._lineage_root_id)) summary.root = row._lineage_root_id
  if (lineage.length > 0) summary.lineage = lineage
  return summary
}

/** Deduplicate by id, drop empty cron runs, newest activity first. */
export function mergeSidebarRows(pages: readonly SessionListPage[]): SidebarSession[] {
  const sessions = new Map<string, SidebarSession>()
  for (const page of pages) {
    for (const row of page.sessions ?? []) {
      const session = toSidebarSession(row)
      if (session && !sessions.has(session.id)) sessions.set(session.id, session)
    }
  }
  return [...sessions.values()].sort((a, b) => b.updatedAt - a.updatedAt)
}

/** Whether one source has rows beyond the page that was read. */
export function sourceHasMore(page: SessionListPage | undefined, offset: number): boolean {
  const rows = page?.sessions?.length ?? 0
  if (typeof page?.total === 'number') return offset + rows < page.total
  // No total: a full page means the window may continue.
  return rows >= SESSION_PAGE_SIZE
}

/** Pins whose chat is not in the loaded rows, by id or by any id of its lineage. */
export function uncoveredPins(pins: readonly string[], rows: readonly PinRowIdentity[]): string[] {
  return [...new Set(pins)].filter(pin => !pinTarget(pin, rows))
}

async function mapLimited<T, R>(items: readonly T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = []
  for (let index = 0; index < items.length; index += BACKFILL_CONCURRENCY) {
    results.push(...await Promise.all(items.slice(index, index + BACKFILL_CONCURRENCY).map(run)))
  }
  return results
}

/**
 * A pinned chat outside the page is still shown: read it by id and, if it auto-compressed
 * since, follow the chain to its live tip so the row is the conversation, not a sealed root.
 */
async function backfillPin(reader: SidebarReader, pin: string): Promise<SidebarSession | null> {
  const detail = await reader.detail(pin).catch(() => null)
  if (!detail) return null
  const root = toSidebarSession(detail)
  if (!root) return null
  if (detail.end_reason !== 'compression') return root

  // Every id of the chain becomes a route and a path segment, so an unusable one is dropped
  // rather than passed on to a dashboard read.
  const chain = (await reader.lineage(pin).catch(() => null))?.filter(isSessionId)
  const tip = chain?.at(-1)
  if (!chain || chain.length < 2 || !tip) return root
  const tipDetail = await reader.detail(tip).catch(() => null)
  const live = tipDetail && toSidebarSession(tipDetail)
  // A chain whose tip cannot be read still names the lineage, so the pin keeps its place.
  return {
    id: tip,
    title: live?.title ?? root.title,
    updatedAt: Math.max(live?.updatedAt ?? 0, root.updatedAt),
    root: chain[0] ?? pin,
    lineage: chain
  }
}

/** The sidebar page: both source lists, pinned chats outside it, and whether more exist. */
export async function sidebarSessions(options: SidebarOptions): Promise<SidebarResult> {
  const { reader } = options
  const offset = pageOffset(options.offset)
  const limit = pageSize(options.limit)
  // An id that cannot name a chat cannot be read from the dashboard either.
  const pins = (options.pins ?? []).filter(isSessionId)
  const pages = await Promise.all(LIST_SOURCES.map((source) => {
    return reader.list(`/api/sessions?limit=${limit}&offset=${offset}&order=recent&${source}`)
  }))

  const sessions = mergeSidebarRows(pages)
  const backfilled = await mapLimited(uncoveredPins(pins, sessions), pin => backfillPin(reader, pin))
  for (const session of backfilled) {
    if (!session) continue
    const existing = sessions.find(row => row.id === session.id)
    // The page may already list the live tip without the projection fields: keep that row (it is
    // the one rendered) and take the identity the chain revealed, so the pin shows as pinned.
    if (existing) {
      existing.root = session.root
      if (session.lineage) existing.lineage = session.lineage
      continue
    }
    sessions.push(session)
  }

  return {
    sessions: sessions.sort((a, b) => b.updatedAt - a.updatedAt),
    hasMore: pages.some(page => sourceHasMore(page, offset))
  }
}
