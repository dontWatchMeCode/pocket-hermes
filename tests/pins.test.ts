import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findSessionRow, moveVisiblePin, pinIdsFor, pinKey, pinTarget, pinnedEntries, reorderPins, replayPins } from '../shared/pins.ts'
import { MAX_PIN_BODY_BYTES } from '../server/utils/body.ts'
import { isSessionId, MAX_PINS, MAX_SESSION_ID_LENGTH, SESSION_ID } from '../server/utils/session-id.ts'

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
  const ids = ['a', 'b', 'c']
  assert.deepEqual(moveVisiblePin(ids, ids, 1, 0), ['b', 'a', 'c'])
  assert.equal(moveVisiblePin(ids, ids, 2, 3), null)
  assert.equal(moveVisiblePin(ids, ids, 0, -1), null)
  assert.equal(moveVisiblePin(ids, ids, -1, 0), null)
})

test('moving rendered pins does not demote pins missing from the sidebar', () => {
  assert.deepEqual(moveVisiblePin(['hidden-first', 'a', 'hidden', 'b'], ['a', 'b'], 0, 1), ['hidden-first', 'b', 'hidden', 'a'])
})

test('a full order fits at the maximum ID length', () => {
  const order = Array.from({ length: MAX_PINS }, (_, i) => String(i).padStart(MAX_SESSION_ID_LENGTH, 'a'))
  assert.ok(Buffer.byteLength(JSON.stringify({ order })) <= MAX_PIN_BODY_BYTES)
})

const plain = { id: 'plain' }
const compressed = { id: 'tip', root: 'root', lineage: ['root', 'middle', 'tip'] }

test('pins key by the lineage root so a compression keeps the pin', () => {
  assert.equal(pinKey(plain), 'plain')
  assert.equal(pinKey(compressed), 'root')
  // A local (unprojected) lineage has no root: its own id is the key.
  assert.equal(pinKey({ id: 'tip2', lineage: ['tip2'] }), 'tip2')
})

test('a stored pin resolves onto the row that holds its id', () => {
  const rows = [plain, compressed]
  assert.equal(pinTarget('plain', rows)?.id, 'plain')
  // Pinned before the compression: the plain id is now a middle segment.
  assert.equal(pinTarget('middle', rows)?.id, 'tip')
  assert.equal(pinTarget('root', rows)?.id, 'tip')
  assert.equal(pinTarget('gone', rows), undefined)
})

test('the pinned section keeps stored order and shows one row per lineage', () => {
  const rows = [plain, compressed]
  assert.deepEqual(pinnedEntries(['middle', 'plain'], rows), [
    { pin: 'middle', row: compressed },
    { pin: 'plain', row: plain }
  ])
  // A stale pin on another id of the same chain is the same row, once.
  assert.deepEqual(pinnedEntries(['root', 'tip'], rows).map(entry => entry.row.id), ['tip'])
  // A pin whose row is not loaded is not rendered; the entry stays in the stored list.
  assert.deepEqual(pinnedEntries(['gone', 'plain'], rows).map(entry => entry.pin), ['plain'])
})

test('unpinning removes every stored id that shows the row as pinned', () => {
  assert.deepEqual(pinIdsFor(compressed, ['root', 'tip', 'other']), ['root', 'tip'])
  assert.deepEqual(pinIdsFor(plain, ['plain']), ['plain'])
  assert.deepEqual(pinIdsFor(plain, ['root', 'other']), [])
})

test('a stored pin on a row that only reports its root still resolves', () => {
  // A gateway that projects the root but not the lineage: `pinKey`/`pinIdsFor` key by the root,
  // so a pin stored under it must land on the row instead of rendering as unpinned.
  const rootOnly = { id: 'tip3', root: 'root3' }
  assert.equal(pinTarget('root3', [rootOnly])?.id, 'tip3')
  assert.deepEqual(pinIdsFor(rootOnly, ['root3']), ['root3'])
  assert.deepEqual(pinnedEntries(['root3'], [rootOnly]).map(entry => entry.row.id), ['tip3'])
  assert.deepEqual(pinTarget('root3', [{ id: 'tip3', lineage: ['root3', 'tip3'] }])?.id, 'tip3')
})

test('a route id resolves to the row that holds it, through its lineage', () => {
  const rows = [plain, compressed]
  assert.equal(findSessionRow('plain', rows)?.id, 'plain')
  // A compressed chat is linked by any earlier id of its chain.
  assert.equal(findSessionRow('middle', rows)?.id, 'tip')
  assert.equal(findSessionRow('root', rows)?.id, 'tip')
  assert.equal(findSessionRow('gone', rows), undefined)
  assert.equal(findSessionRow(undefined, rows), undefined)
})

test('session ids that name a directory are rejected everywhere', () => {
  // `.` and `..` survive `encodeURIComponent`, so a pin or route carrying one would make the
  // dashboard read `GET /api/` or a parent path.
  for (const id of ['.', '..', 'a..b', '..a', 'a..']) {
    assert.equal(isSessionId(id), false, id)
    assert.doesNotMatch(id, SESSION_ID)
  }
  for (const id of ['abc', 'ses_01J.abc:def-1', 'a.b']) {
    assert.equal(isSessionId(id), true, id)
    assert.match(id, SESSION_ID)
  }
  for (const value of ['', '../etc', 'a/b', 'x'.repeat(MAX_SESSION_ID_LENGTH + 1), 42, null, undefined]) {
    assert.equal(isSessionId(value), false, String(value))
  }
})

test('a reorder names the stored pin id, so a legacy pin survives a drag', () => {
  // The row shows as pinned through its pre-compression id; reordering must move that id.
  const stored = ['middle', 'plain']
  const visible = ['middle', 'plain']
  assert.deepEqual(moveVisiblePin(stored, visible, 0, 1), ['plain', 'middle'])
  assert.deepEqual(reorderPins(['root', 'middle', 'other'], ['middle']), ['middle', 'root', 'other'])
})
