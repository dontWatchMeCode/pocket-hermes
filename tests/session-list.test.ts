import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { HermesListRow, SessionListPage, SidebarReader } from '../server/utils/session-list.ts'
import { sidebarSessions, toSidebarSession } from '../server/utils/session-list.ts'
import { pinTarget } from '../shared/pins.ts'
import { mergedRefresh, SESSION_PAGE_SIZE } from '../shared/session-page.ts'

function row(id: string, overrides: Partial<HermesListRow> = {}): HermesListRow {
  return { id, title: null, source: 'gui', message_count: 0, last_active: null, started_at: 1, ...overrides }
}

interface Calls {
  list: string[]
  detail: string[]
  lineage: string[]
}

function reader(options: {
  chats?: SessionListPage
  cron?: SessionListPage
  details?: Record<string, HermesListRow | null>
  chains?: Record<string, string[]>
} = {}): { reader: SidebarReader, calls: Calls } {
  const calls: Calls = { list: [], detail: [], lineage: [] }
  return {
    calls,
    reader: {
      async list(path) {
        calls.list.push(path)
        return path.includes('exclude_sources') ? options.chats ?? { sessions: [] } : options.cron ?? { sessions: [] }
      },
      async detail(id) {
        calls.detail.push(id)
        return options.details?.[id] ?? null
      },
      async lineage(id) {
        calls.lineage.push(id)
        return options.chains?.[id] ?? null
      }
    }
  }
}

test('sidebar requests DB-filtered chats and populated cron runs, preserving drafts', async () => {
  const { reader: read, calls } = reader({
    chats: { sessions: [row('draft'), row('chat', { message_count: 3 })] },
    cron: { sessions: [row('cron-chat', { source: 'cron', message_count: 2 })] }
  })
  const sessions = await sidebarSessions({ reader: read })
  assert.deepEqual(calls.list, [
    '/api/sessions?limit=100&offset=0&order=recent&exclude_sources=cron&min_messages=0',
    '/api/sessions?limit=100&offset=0&order=recent&source=cron&min_messages=1'
  ])
  assert.deepEqual(sessions.sessions.map(session => session.id), ['draft', 'chat', 'cron-chat'])
  assert.equal(sessions.sessions[0]?.title, 'Untitled')
})

test('sidebar deduplicates rows, rejects empty cron backfills and sorts by activity', async () => {
  const pin = row('pin', { title: '  Pinned  ', last_active: 3 })
  const { reader: read } = reader({
    chats: { sessions: [row('older'), pin, row('empty-cron', { source: 'cron' })] },
    cron: { sessions: [row('cron-chat', { source: 'cron', message_count: 2, last_active: 4 }), pin] }
  })
  const { sessions } = await sidebarSessions({ reader: read })
  assert.deepEqual(sessions, [
    { id: 'cron-chat', title: 'Untitled', updatedAt: 4000 },
    { id: 'pin', title: 'Pinned', updatedAt: 3000 },
    { id: 'older', title: 'Untitled', updatedAt: 1000 }
  ])
})

test('unknown cron message counts in a response are not treated as empty', async () => {
  const { reader: read } = reader({
    cron: { sessions: [row('unknown', { source: 'cron', message_count: undefined as unknown as number })] }
  })
  const { sessions } = await sidebarSessions({ reader: read })
  assert.deepEqual(sessions.map(session => session.id), ['unknown'])
})

test('sidebar propagates request failures rather than silently returning a partial list', async () => {
  await assert.rejects(sidebarSessions({
    reader: {
      list: async (path) => {
        if (path.includes('exclude_sources')) return { sessions: [row('draft')] }
        throw new Error('upstream unavailable')
      },
      detail: async () => null,
      lineage: async () => null
    }
  }), /upstream unavailable/)
})

test('compression lineage is passed through and absence is tolerated', () => {
  // Shape of a projected root row: tip id, chain ids and the root id (session_list.py).
  const projected = toSidebarSession(row('tip', {
    title: 'Long chat',
    last_active: 10,
    _lineage_root_id: 'root',
    _lineage_ids: ['root', 'middle', 'tip'],
    continuation_kind: 'compression'
  }))
  assert.deepEqual(projected, {
    id: 'tip',
    title: 'Long chat',
    updatedAt: 10_000,
    root: 'root',
    lineage: ['root', 'middle', 'tip']
  })
  // An older gateway omits both fields: the row stays a plain chat.
  assert.deepEqual(toSidebarSession(row('plain', { last_active: 2 })), {
    id: 'plain',
    title: 'Untitled',
    updatedAt: 2000
  })
})

test('paging sends offset/limit and reports more from the upstream totals', async () => {
  const { reader: read, calls } = reader({
    chats: { sessions: [row('chat', { last_active: 2 })], total: 103 },
    cron: { sessions: [row('run', { source: 'cron', message_count: 1, last_active: 1 })], total: 101 }
  })
  const page = await sidebarSessions({ reader: read, offset: 100, limit: 100 })
  assert.match(calls.list[0]!, /limit=100&offset=100/)
  assert.match(calls.list[1]!, /limit=100&offset=100/)
  assert.deepEqual(page.sessions.map(session => session.id), ['chat', 'run'])
  assert.equal(page.hasMore, true)
})

test('a page beyond the last rows reports no more', async () => {
  const { reader: read } = reader({
    chats: { sessions: [row('chat')], total: 1 },
    cron: { sessions: [], total: 0 }
  })
  assert.equal((await sidebarSessions({ reader: read, offset: 100 })).hasMore, false)
})
test('a full page without a total still offers more', async () => {
  const { reader: read } = reader({
    chats: { sessions: Array.from({ length: 100 }, (_, index) => row(`s${index}`)) }
  })
  assert.equal((await sidebarSessions({ reader: read })).hasMore, true)
})

test('a pin outside the loaded page is fetched by id', async () => {
  const { reader: read, calls } = reader({
    chats: { sessions: [row('recent', { last_active: 5 })], total: 1 },
    details: { old: row('old', { title: 'Old pin', last_active: 1 }) }
  })
  const { sessions } = await sidebarSessions({ reader: read, pins: ['old'] })
  assert.deepEqual(calls.detail, ['old'])
  assert.deepEqual(sessions.map(session => session.id), ['recent', 'old'])
})

test('a pin on a lineage id inside a loaded row needs no extra read', async () => {
  const { reader: read, calls } = reader({
    chats: {
      sessions: [row('tip', { _lineage_root_id: 'root', _lineage_ids: ['root', 'tip'], continuation_kind: 'compression' })]
    }
  })
  const { sessions } = await sidebarSessions({ reader: read, pins: ['root'] })
  assert.deepEqual(calls.detail, [])
  assert.equal(sessions.length, 1)
})

test('a pin on a compressed chat outside the page follows the chain to its live tip', async () => {
  const { reader: read, calls } = reader({
    details: {
      root: row('root', { title: 'Pinned chat', last_active: 1, end_reason: 'compression' }),
      tip: row('tip', { title: 'Pinned chat', last_active: 9 })
    },
    chains: { root: ['root', 'middle', 'tip'] }
  })
  const { sessions } = await sidebarSessions({ reader: read, pins: ['root'] })
  assert.deepEqual(calls.detail, ['root', 'tip'])
  assert.deepEqual(sessions, [{
    id: 'tip',
    title: 'Pinned chat',
    updatedAt: 9000,
    root: 'root',
    lineage: ['root', 'middle', 'tip']
  }])
})

test('a pin whose chat is gone is dropped instead of failing the list', async () => {
  const { reader: read } = reader({
    chats: { sessions: [row('kept')], total: 1 },
    details: { deleted: null }
  })
  const { sessions } = await sidebarSessions({ reader: read, pins: ['deleted'] })
  assert.deepEqual(sessions.map(session => session.id), ['kept'])
})

test('a backfilled pin merges its lineage onto a tip row the page already lists', async () => {
  // The page lists the live tip without the projection fields; the pin sits on the sealed root.
  // Pushing a second copy of the tip would list one conversation twice, and dropping the
  // identity would leave the pin looking unpinned.
  const { reader: read } = reader({
    chats: { sessions: [row('tip', { title: 'Loaded tip', last_active: 2 })] },
    details: {
      root: row('root', { title: 'Pinned chat', last_active: 1, end_reason: 'compression' }),
      tip: row('tip', { title: 'Loaded tip', last_active: 9 })
    },
    chains: { root: ['root', 'middle', 'tip'] }
  })
  const { sessions } = await sidebarSessions({ reader: read, pins: ['root'] })
  assert.equal(sessions.length, 1)
  assert.equal(sessions[0]?.title, 'Loaded tip')
  assert.equal(sessions[0]?.root, 'root')
  assert.deepEqual(sessions[0]?.lineage, ['root', 'middle', 'tip'])
  assert.equal(pinTarget('root', sessions)?.id, 'tip')
})

test('pin ids that name a directory are never read from the dashboard', async () => {
  // `.` and `..` survive encodeURIComponent, so reading one would hit `GET /api/` or a parent.
  const { reader: read, calls } = reader({
    chats: { sessions: [row('kept')], total: 1 },
    details: { kept2: row('kept2', { last_active: 1 }) }
  })
  const { sessions } = await sidebarSessions({ reader: read, pins: ['.', '..', 'a..b', 'kept2'] })
  assert.deepEqual(calls.detail, ['kept2'])
  assert.deepEqual(sessions.map(session => session.id), ['kept', 'kept2'])
})

test('invalid ids in a reported lineage are dropped, so no path is built from them', async () => {
  const { reader: read, calls } = reader({
    details: {
      root: row('root', { title: 'Pinned chat', last_active: 1, end_reason: 'compression' }),
      tip: row('tip', { title: 'Pinned chat', last_active: 9 })
    },
    chains: { root: ['root', 'mid..dle', 'tip'] }
  })
  const { sessions } = await sidebarSessions({ reader: read, pins: ['root'] })
  assert.deepEqual(calls.detail, ['root', 'tip'])
  assert.deepEqual(sessions, [{
    id: 'tip',
    title: 'Pinned chat',
    updatedAt: 9000,
    root: 'root',
    lineage: ['root', 'tip']
  }])
})

test('one page size bounds every list read, however the caller asks', async () => {
  assert.equal(SESSION_PAGE_SIZE, 100)
  const { reader: read, calls } = reader({ chats: { sessions: [row('chat')] }, cron: { sessions: [] } })
  await sidebarSessions({ reader: read, limit: 10_000 })
  assert.match(calls.list[0]!, /limit=100&/)
  await sidebarSessions({ reader: read, limit: 0 })
  assert.match(calls.list[2]!, /limit=1&/)
  await sidebarSessions({ reader: read, limit: Number.NaN, offset: -5 })
  assert.match(calls.list[4]!, /limit=100&offset=0&/)
})

test('a refresh keeps rows that activity pushed below its window, and drops them when the list is whole', () => {
  const row = (id: string) => ({ id, title: id })
  // Two pages loaded; a newer chat reorders the list, pushing a previously loaded row below the window.
  const before = [row('a'), row('b'), row('c'), row('d')]
  const pages = [
    { sessions: [row('fresh'), row('a'), row('b')], hasMore: true },
    { sessions: [row('c')], hasMore: true }
  ]
  assert.deepEqual(mergedRefresh(pages, before), { sessions: [row('fresh'), row('a'), row('b'), row('c'), row('d')], hasMore: true })
  // No pages beyond the window: the union is the whole list, so a row missing from it is gone.
  const whole = [{ sessions: [row('fresh'), row('a'), row('b'), row('c')], hasMore: false }]
  assert.deepEqual(mergedRefresh(whole, before), { sessions: [row('fresh'), row('a'), row('b'), row('c')], hasMore: false })
})
