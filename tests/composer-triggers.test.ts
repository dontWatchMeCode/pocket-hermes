import assert from 'node:assert/strict'
import { test } from 'node:test'
import { composerTrigger, insertCompletion, isBuiltinDispatchRefusal } from '../shared/composer-triggers.ts'

test('slash triggers only at the start of the first line', () => {
  assert.deepEqual(composerTrigger('/mod', 4), { kind: 'slash', start: 0, query: '/mod' })
  assert.deepEqual(composerTrigger('/model sonnet', 13), { kind: 'slash', start: 0, query: '/model sonnet' })
  assert.equal(composerTrigger('use /mod', 8), null)
  assert.equal(composerTrigger('line\n/mod', 9), null)
  assert.equal(composerTrigger('/', 1)?.query, '/')
})

test('at triggers at a token boundary and reports the token start', () => {
  assert.deepEqual(composerTrigger('@src/ma', 8), { kind: 'mention', start: 0, query: 'src/ma' })
  assert.deepEqual(composerTrigger('look at @src/ma', 16), { kind: 'mention', start: 8, query: 'src/ma' })
  assert.equal(composerTrigger('me@example.com', 14), null)
  assert.equal(composerTrigger('@file:src/a.ts ', 15), null)
  // The slash line wins even if it contains an @ argument.
  assert.equal(composerTrigger('/skill @src', 11)?.kind, 'slash')
})

test('accepted rows replace exactly the trigger token', () => {
  const slash = composerTrigger('/mo', 3)!
  assert.deepEqual(insertCompletion('/mo', slash, 3, '/model '), { text: '/model ', caret: 7 })
  const mention = composerTrigger('look at @sr', 11)!
  assert.deepEqual(insertCompletion('look at @sr rest', mention, 11, '@folder:src/'), { text: 'look at @folder:src/ rest', caret: 20 })
})

test('only the generic dispatch refusal falls back to slash.exec', () => {
  assert.equal(isBuiltinDispatchRefusal('not a quick/plugin/bundle/skill command: status'), true)
  assert.equal(isBuiltinDispatchRefusal('not a quick/plugin/skill command: help'), true)
  assert.equal(isBuiltinDispatchRefusal('session not found'), false)
})
