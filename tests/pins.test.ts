import assert from 'node:assert/strict'
import { test } from 'node:test'
import { movePin, reorderPins, replayPins } from '../shared/pins.ts'

test('pending clicks replay over the confirmed list in order', () => {
  assert.deepEqual(replayPins(['a'], [{ id: 'b', pin: true }, { id: 'a', pin: false }]), ['b'])
  // Pin then unpin of an unpinned chat: shown unpinned while both are out, and still unpinned
  // after the pin fails and is dropped, instead of "undoing" it into a stale pin.
  assert.deepEqual(replayPins([], [{ id: 'a', pin: true }, { id: 'a', pin: false }]), [])
  assert.deepEqual(replayPins([], [{ id: 'a', pin: false }]), [])
  // A reload mid-write keeps the click that is still in flight.
  assert.deepEqual(replayPins(['x', 'y'], [{ id: 'y', pin: false }]), ['x'])
})

test('a reorder keeps pins it does not name and ignores ones that are gone', () => {
  assert.deepEqual(reorderPins(['a', 'b', 'c'], ['c', 'a', 'b']), ['c', 'a', 'b'])
  // A stale browser never saw `d`: it stays, after the named ones.
  assert.deepEqual(reorderPins(['d', 'a', 'b'], ['b', 'a']), ['b', 'a', 'd'])
  // `x` was unpinned elsewhere meanwhile; duplicates collapse.
  assert.deepEqual(reorderPins(['a', 'b'], ['x', 'b', 'b', 'a']), ['b', 'a'])
})

test('reorders replay with clicks, in order', () => {
  assert.deepEqual(replayPins(['a', 'b'], [{ order: ['b', 'a'] }, { id: 'c', pin: true }]), ['c', 'b', 'a'])
  assert.deepEqual(replayPins(['a', 'b', 'c'], [{ id: 'b', pin: false }, { order: ['c', 'b', 'a'] }]), ['c', 'a'])
})

test('keyboard moves stop at either end', () => {
  assert.deepEqual(movePin(['a', 'b', 'c'], 'b', -1), ['b', 'a', 'c'])
  assert.deepEqual(movePin(['a', 'b', 'c'], 'c', 1), ['a', 'b', 'c'])
  assert.deepEqual(movePin(['a', 'b', 'c'], 'a', -1), ['a', 'b', 'c'])
  assert.deepEqual(movePin(['a'], 'z', 1), ['a'])
})
