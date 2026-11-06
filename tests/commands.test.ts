import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gatewayRequest, MUTATION_METHODS } from '../server/utils/gateway-policy.ts'
import { composerTrigger, insertCompletion, isBuiltinDispatchRefusal } from '../shared/composer-triggers.ts'

const frame = (method: string, params: Record<string, unknown>) => ({ jsonrpc: '2.0', id: 1, method, params })

test('completion and command RPCs accept the shapes the composer sends', () => {
  assert.equal(gatewayRequest(frame('complete.slash', { text: '/mo', session_id: 'ses_1' })).method, 'complete.slash')
  assert.equal(gatewayRequest(frame('complete.path', { word: '@src/', cwd: '/opt/data', session_id: 'ses_1' })).method, 'complete.path')
  assert.equal(gatewayRequest(frame('command.dispatch', { name: 'help', arg: 'skills', session_id: 'ses_1' })).method, 'command.dispatch')
  assert.equal(gatewayRequest(frame('slash.exec', { session_id: 'ses_1', command: '/help skills' })).method, 'slash.exec')
})

test('command RPCs reject extra keys, empty names and oversized arguments', () => {
  assert.throws(() => gatewayRequest(frame('command.dispatch', { name: '', session_id: 'ses_1' })))
  assert.throws(() => gatewayRequest(frame('command.dispatch', { name: 'help', profile: 'other', session_id: 'ses_1' })))
  assert.throws(() => gatewayRequest(frame('command.dispatch', { name: 'help', arg: 'x'.repeat(20_001), session_id: 'ses_1' })))
  assert.throws(() => gatewayRequest(frame('slash.exec', { session_id: 'ses_1', command: '' })))
  assert.throws(() => gatewayRequest(frame('complete.slash', { text: 'x'.repeat(2_001), session_id: 'ses_1' })))
})

test('only executing commands are read-only mutations; completions stay readable', () => {
  assert.ok(MUTATION_METHODS.includes('command.dispatch'))
  assert.ok(MUTATION_METHODS.includes('slash.exec'))
  assert.ok(!MUTATION_METHODS.includes('complete.slash'))
  assert.ok(!MUTATION_METHODS.includes('complete.path'))
})

test('trigger parsing covers the composer paths the UI uses', () => {
  assert.equal(composerTrigger('/he', 3)?.kind, 'slash')
  assert.equal(composerTrigger('hi @sr', 6)?.kind, 'mention')
  assert.equal(composerTrigger('me@host', 7), null)
  assert.deepEqual(insertCompletion('@sr', composerTrigger('@sr', 3)!, 3, '@folder:src/'), {
    text: '@folder:src/',
    caret: 12
  })
  assert.equal(isBuiltinDispatchRefusal('not a quick/plugin/bundle/skill command: status'), true)
})
