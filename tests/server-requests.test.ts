import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cancelledRequests, claimRequests, requestOwner, withRequests } from '../shared/server-requests.ts'

const request = (id: string, session_id?: string) => ({ id, params: { session_id } })

test('request ownership distinguishes a known runtime from an unidentified one', () => {
  for (const [session, runtime, expected] of [
    ['saved', undefined, 'own'],
    ['runtime', 'runtime', 'own'],
    ['other', 'runtime', 'foreign'],
    ['runtime', undefined, 'unknown'],
    [undefined, undefined, 'unknown'],
    [undefined, 'runtime', 'foreign']
  ] as const) {
    assert.equal(requestOwner(request('id', session), 'saved', runtime), expected)
  }
})

test('claiming held requests separates ownership and replay replaces one card', () => {
  const own = request('one', 'runtime')
  const foreign = request('two', 'elsewhere')
  assert.deepEqual(claimRequests([own, foreign], 'saved', 'runtime'), { own: [own], foreign: [foreign] })
  const replay = request('one', 'runtime')
  assert.deepEqual(withRequests([own, foreign], [replay]), [foreign, replay])
})

test('cancellation requires owned payload identity and string request ids', () => {
  assert.deepEqual([...cancelledRequests({ session_id: 'other', request_ids: ['one'] }, 'saved', 'runtime')], [])
  assert.deepEqual([...cancelledRequests({ stored_session_id: 'saved', request_ids: ['one', 42] }, 'saved', undefined)], ['one'])
  assert.deepEqual([...cancelledRequests({ session_id: 'runtime', request_ids: ['one'] }, 'saved', 'runtime')], ['one'])
})
