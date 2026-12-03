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

test('a sidebar completion requires a transition to idle, not a missing entry', () => {
  assert.deepEqual(finishedSessions(
    { a: 'working', b: 'idle', c: 'waiting', missing: 'streaming' },
    { a: 'idle', b: 'idle', c: 'streaming', new: 'idle' }
  ), ['a'])
})
