import assert from 'node:assert/strict'
import { test } from 'node:test'
import { replayPins } from '../shared/pins.ts'

test('pending clicks replay over the confirmed list in order', () => {
  assert.deepEqual(replayPins(['a'], [{ id: 'b', pin: true }, { id: 'a', pin: false }]), ['b'])
  // Pin then unpin of an unpinned chat: shown unpinned while both are out, and still unpinned
  // after the pin fails and is dropped, instead of "undoing" it into a stale pin.
  assert.deepEqual(replayPins([], [{ id: 'a', pin: true }, { id: 'a', pin: false }]), [])
  assert.deepEqual(replayPins([], [{ id: 'a', pin: false }]), [])
  // A reload mid-write keeps the click that is still in flight.
  assert.deepEqual(replayPins(['x', 'y'], [{ id: 'y', pin: false }]), ['x'])
})
