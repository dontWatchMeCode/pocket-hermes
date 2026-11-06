import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cleanCompletionLabel, composerTrigger, insertCompletion, isBuiltinDispatchRefusal, parseSlashCommand, replaceRange } from '../shared/composer-triggers.ts'

test('slash triggers only at the start of the first line', () => {
  assert.deepEqual(composerTrigger('/mod', 4), { kind: 'slash', start: 0, end: 4, query: '/mod' })
  assert.deepEqual(composerTrigger('/model sonnet', 13), { kind: 'slash', start: 0, end: 13, query: '/model sonnet' })
  assert.equal(composerTrigger('use /mod', 8), null)
  assert.equal(composerTrigger('line\n/mod', 9), null)
  assert.equal(composerTrigger('/', 1)?.query, '/')
})

test('at triggers at a token boundary and reports the token start', () => {
  assert.deepEqual(composerTrigger('@src/ma', 8), { kind: 'mention', start: 0, end: 7, query: 'src/ma' })
  assert.deepEqual(composerTrigger('look at @src/ma', 16), { kind: 'mention', start: 8, end: 15, query: 'src/ma' })
  assert.equal(composerTrigger('me@example.com', 14), null)
  assert.equal(composerTrigger('@file:src/a.ts ', 15), null)
  // The slash line wins even if it contains an @ argument.
  assert.equal(composerTrigger('/skill @src', 11)?.kind, 'slash')
})

test('accepted rows replace the whole token, even from a caret inside it', () => {
  const slash = composerTrigger('/mode', 3)!
  assert.deepEqual(insertCompletion('/mode', slash, '/model '), { text: '/model ', caret: 7 })
  const mention = composerTrigger('look at @sr', 11)!
  assert.deepEqual(insertCompletion('look at @sr rest', mention, '@folder:src/'), { text: 'look at @folder:src/ rest', caret: 20 })
  // Caret inside an unfinished path: the tail must not survive the replacement.
  const middle = composerTrigger('look at @src/main.ts', 13)!
  assert.deepEqual(insertCompletion('look at @src/main.ts', middle, '@file:src/main.ts '), {
    text: 'look at @file:src/main.ts ',
    caret: 26
  })
})

test('arg completions replace from the gateway column without inventing a second slash', () => {
  // The gateway reports `/model ` + arg as replace_from 7 (0-based column).
  assert.deepEqual(replaceRange('/model ', 7, 7, 'sonnet '), { text: '/model sonnet ', caret: 14 })
  assert.deepEqual(replaceRange('/model mo', 7, 9, 'sonnet '), { text: '/model sonnet ', caret: 14 })
})

test('completion labels cannot spoof a path with bidi or control characters', () => {
  assert.equal(cleanCompletionLabel('\u202Egnp.exe'), 'gnp.exe')
  assert.equal(cleanCompletionLabel('src\u0000/file.ts'), 'src/file.ts')
  assert.equal(cleanCompletionLabel('@folder:src/'), '@folder:src/')
})

test('slash parsing is the one rule used by submit and execution', () => {
  assert.deepEqual(parseSlashCommand('/help skills'), { name: 'help', arg: 'skills', raw: '/help skills' })
  assert.deepEqual(parseSlashCommand('/stop'), { name: 'stop', arg: '', raw: '/stop' })
  assert.equal(parseSlashCommand('  /help'), null)
  assert.equal(parseSlashCommand('/home/user is broken'), null)
  assert.equal(parseSlashCommand('see /help'), null)
  assert.equal(parseSlashCommand('/'), null)
  assert.equal(parseSlashCommand('//help'), null)
  assert.equal(parseSlashCommand('/help\nmore'), null)
  assert.equal(parseSlashCommand('/help\n').name, 'help')
  assert.equal(parseSlashCommand('/help\r\n').name, 'help')
  assert.equal(parseSlashCommand('/help  \n').arg, '')
})

test('only the generic dispatch refusal falls back to slash.exec', () => {
  assert.equal(isBuiltinDispatchRefusal('not a quick/plugin/bundle/skill command: status'), true)
  assert.equal(isBuiltinDispatchRefusal('not a quick/plugin/skill command: help'), true)
  assert.equal(isBuiltinDispatchRefusal('session not found'), false)
})
