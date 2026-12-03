import assert from 'node:assert/strict'
import { test } from 'node:test'
import { delegateRunningLabel, finishedSessions, runningDelegateCount } from '../shared/session-badges.ts'

test('only running delegates count; duplicate child IDs count once', () => {
  const active = { subagent_id: 'a', status: 'running' } as const
  assert.equal(runningDelegateCount([
    active, active, { subagent_id: 'b', status: 'running' },
    { subagent_id: 'c', status: 'completed' }, { subagent_id: 'd', status: 'queued' }
  ]), 2)
  assert.equal(delegateRunningLabel(1), '1 delegate running')
  assert.equal(delegateRunningLabel(2), '2 delegates running')
})

test('only a producing reply marks a chat unread when it ends', () => {
  assert.deepEqual(finishedSessions(
    { a: 'working', b: 'streaming', c: 'starting', d: 'waiting', e: 'resuming', missing: 'working' },
    { a: 'idle', b: 'idle', c: 'idle', d: 'idle', e: 'idle', fresh: 'idle' }
  ), ['a', 'b'])
})
