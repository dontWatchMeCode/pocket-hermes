import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DRAFT_KEY_PREFIX,
  DRAFT_MAX_AGE_MS,
  DRAFT_MAX_CHARS,
  draftFromStore,
  draftKey,
  draftWrite,
  forgetDraftOf,
  NEW_DRAFT_ID,
  staleDraftKeys
} from '../shared/draft.ts'

test('drafts are keyed per chat, with one fixed key for the start page', () => {
  assert.equal(draftKey('8f14e45f-ceea-467f-a1d3-9e3f6d2c1b7a'), `${DRAFT_KEY_PREFIX}8f14e45f-ceea-467f-a1d3-9e3f6d2c1b7a`)
  assert.equal(draftKey(NEW_DRAFT_ID), 'hermes-pwa:draft:new')
  assert.notEqual(draftKey('a'), draftKey('b'))
})

test('text worth restoring is stored with its timestamp, byte for byte', () => {
  assert.deepEqual(draftWrite('hello', 1000), { action: 'store', value: '{"text":"hello","at":1000}' })
  // Leading spaces and newlines matter: a slash command only counts at column 0.
  assert.deepEqual(draftWrite('  hi\n', 2000), { action: 'store', value: '{"text":"  hi\\n","at":2000}' })
  assert.deepEqual(draftWrite('', 1000), { action: 'remove' })
  assert.deepEqual(draftWrite(' \n\t ', 1000), { action: 'remove' })
})

test('a draft longer than the cap leaves the last saved copy alone instead of clearing it', () => {
  const atCap = 'x'.repeat(DRAFT_MAX_CHARS)
  assert.equal(draftWrite(atCap, 1000).action, 'store')
  // Removing here would delete the only good copy the moment the user pastes too much.
  assert.deepEqual(draftWrite(`${atCap}x`, 1000), { action: 'keep' })
})

test('stored drafts come back unchanged until they age out', () => {
  const value = JSON.stringify({ text: 'line one\nline two', at: 1_000 })
  assert.equal(draftFromStore(value, 1_000), 'line one\nline two')
  assert.equal(draftFromStore(value, 1_000 + DRAFT_MAX_AGE_MS), 'line one\nline two')
  assert.equal(draftFromStore(value, 1_000 + DRAFT_MAX_AGE_MS + 1), '')
})

test('unreadable, blank or oversized stored values restore as empty', () => {
  const now = 10_000
  assert.equal(draftFromStore('plain text from an older build', now), '')
  assert.equal(draftFromStore('{"text":"  ","at":1}', now), '')
  assert.equal(draftFromStore('{"text":"x","at":"1"}', now), '')
  assert.equal(draftFromStore('{"text":1,"at":1}', now), '')
  assert.equal(draftFromStore('{}', now), '')
  assert.equal(draftFromStore('null', now), '')
  assert.equal(draftFromStore(null, now), '')
  assert.equal(draftFromStore(undefined, now), '')
  assert.equal(draftFromStore('', now), '')
  assert.equal(draftFromStore(JSON.stringify({ text: 'x'.repeat(DRAFT_MAX_CHARS + 1), at: now }), now), '')
})

test('only stale or unreadable draft entries are pruned', () => {
  const now = 10 * DRAFT_MAX_AGE_MS
  const entries = [
    { key: draftKey('fresh'), value: JSON.stringify({ text: 'a', at: now }) },
    { key: draftKey('old'), value: JSON.stringify({ text: 'b', at: 0 }) },
    { key: draftKey('junk'), value: 'plain text from an older build' },
    { key: 'another-app:setting', value: 'keep me' }
  ]
  assert.deepEqual(staleDraftKeys(entries, now), [draftKey('old'), draftKey('junk')])
})

test('forgetDraftOf drops another page\'s stored draft and tolerates unavailable storage', () => {
  const store = new Map<string, string>()
  const restore = (globalThis as { window?: unknown }).window
  ;(globalThis as { window?: unknown }).window = { localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value), removeItem: (key: string) => store.delete(key) } }
  try {
    store.set(draftKey(NEW_DRAFT_ID), JSON.stringify(draftWrite('typed on the start page') as { value: string }))
    forgetDraftOf(NEW_DRAFT_ID)
    assert.equal(store.has(draftKey(NEW_DRAFT_ID)), false)
    // Absent key, absent window: nothing to clean, nothing to throw.
    forgetDraftOf(NEW_DRAFT_ID)
  } finally {
    ;(globalThis as { window?: unknown }).window = restore
  }
  ;(globalThis as { window?: unknown }).window = undefined
  forgetDraftOf(NEW_DRAFT_ID)
  ;(globalThis as { window?: unknown }).window = restore
})
