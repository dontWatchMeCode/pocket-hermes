import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DRAFT_KEY_PREFIX, DRAFT_MAX_CHARS, draftFromStore, draftKey, draftToStore, NEW_DRAFT_ID } from '../shared/draft.ts'

test('drafts are keyed per chat, with one fixed key for the start page', () => {
  assert.equal(draftKey('8f14e45f-ceea-467f-a1d3-9e3f6d2c1b7a'), `${DRAFT_KEY_PREFIX}8f14e45f-ceea-467f-a1d3-9e3f6d2c1b7a`)
  assert.equal(draftKey(NEW_DRAFT_ID), 'hermes-pwa:draft:new')
  assert.notEqual(draftKey('a'), draftKey('b'))
})

test('only text worth restoring is stored, byte for byte', () => {
  assert.equal(draftToStore('hello'), 'hello')
  // Leading spaces and newlines matter: a slash command only counts at column 0.
  assert.equal(draftToStore('  hi\n'), '  hi\n')
  assert.equal(draftToStore(''), null)
  assert.equal(draftToStore(' \n\t '), null)
})

test('a draft longer than the cap is left unsaved instead of truncated', () => {
  const atCap = 'x'.repeat(DRAFT_MAX_CHARS)
  assert.equal(draftToStore(atCap), atCap)
  assert.equal(draftToStore(`${atCap}x`), null)
})

test('stored values come back unchanged, and junk comes back empty', () => {
  assert.equal(draftFromStore('line one\nline two'), 'line one\nline two')
  assert.equal(draftFromStore('  '), '')
  assert.equal(draftFromStore(''), '')
  assert.equal(draftFromStore(null), '')
  assert.equal(draftFromStore(undefined), '')
  assert.equal(draftFromStore('x'.repeat(DRAFT_MAX_CHARS + 1)), '')
})
