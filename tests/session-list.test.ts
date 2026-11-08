import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { HermesSession } from '../server/utils/hermes.ts'
import { sidebarSessions } from '../server/utils/session-list.ts'

function row(id: string, overrides: Partial<HermesSession> = {}): HermesSession {
  return { id, title: null, source: 'gui', message_count: 0, last_active: null, started_at: 1, ...overrides }
}

test('sidebar requests DB-filtered chats and populated cron runs, preserving drafts', async () => {
  const paths: string[] = []
  const sessions = await sidebarSessions(async (path) => {
    paths.push(path)
    return path.includes('exclude_sources')
      ? { sessions: [row('draft'), row('chat', { message_count: 3 })] }
      : { sessions: [row('cron-chat', { source: 'cron', message_count: 2 })] }
  })
  assert.deepEqual(paths, [
    '/api/sessions?limit=100&order=recent&exclude_sources=cron&min_messages=0',
    '/api/sessions?limit=100&order=recent&source=cron&min_messages=1'
  ])
  assert.deepEqual(sessions.map(session => session.id), ['draft', 'chat', 'cron-chat'])
  assert.equal(sessions[0]?.title, 'Untitled')
})

test('sidebar deduplicates backfilled pins, rejects empty cron backfills and sorts by activity', async () => {
  const pin = row('pin', { title: '  Pinned  ', last_active: 3 })
  const sessions = await sidebarSessions(async path => ({
    sessions: path.includes('exclude_sources')
      ? [row('older'), pin, row('empty-cron', { source: 'cron' })]
      : [row('cron-chat', { source: 'cron', message_count: 2, last_active: 4 }), pin]
  }))
  assert.deepEqual(sessions, [
    { id: 'cron-chat', title: 'Untitled', updatedAt: 4000 },
    { id: 'pin', title: 'Pinned', updatedAt: 3000 },
    { id: 'older', title: 'Untitled', updatedAt: 1000 }
  ])
})

test('unknown cron message counts in a response are not treated as empty', async () => {
  const sessions = await sidebarSessions(async path => ({
    sessions: path.includes('exclude_sources') ? [] : [row('unknown', { source: 'cron', message_count: undefined as unknown as number })]
  }))
  assert.deepEqual(sessions.map(session => session.id), ['unknown'])
})

test('sidebar propagates request failures rather than silently returning a partial list', async () => {
  await assert.rejects(sidebarSessions(async (path) => {
    if (path.includes('exclude_sources')) return { sessions: [row('draft')] }
    throw new Error('upstream unavailable')
  }), /upstream unavailable/)
})
