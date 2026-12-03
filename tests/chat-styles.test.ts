import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { chatStyle } from '../shared/chat-style.ts'

const dir = await mkdtemp(join(tmpdir(), 'chat-styles-'))
const file = join(dir, 'chat-styles.json')
Object.assign(globalThis, { useRuntimeConfig: () => ({ chatStylesFile: file }) })
const { readChatStyles, setChatStyle } = await import('../server/utils/chat-styles.ts')

test('only known icons and colors are styles; the default is no entry', () => {
  assert.deepEqual(chatStyle({ icon: 'i-lucide-bug', color: 'red' }), { icon: 'i-lucide-bug', color: 'red' })
  assert.equal(chatStyle({ icon: 'i-lucide-message-circle', color: 'neutral' }), null)
  assert.equal(chatStyle({ icon: 'i-mdi-bug', color: 'red' }), null)
  assert.equal(chatStyle({ icon: 'i-lucide-bug', color: 'toString' }), null)
  assert.equal(chatStyle(null), null)
})

test('styles are set per chat, reset by the default, and survive a reload', async () => {
  assert.deepEqual(await readChatStyles(), {})
  await setChatStyle('a', { icon: 'i-lucide-bug', color: 'red' })
  await setChatStyle('b', { icon: 'i-lucide-code', color: 'blue' })
  assert.deepEqual(await setChatStyle('a', null), { b: { icon: 'i-lucide-code', color: 'blue' } })
  assert.deepEqual(await setChatStyle('b', { icon: 'i-lucide-message-circle', color: 'neutral' }), {})
  await setChatStyle('c', { icon: 'i-lucide-star', color: 'amber' })
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { styles: { c: { icon: 'i-lucide-star', color: 'amber' } } })
})

test('concurrent writes all land', async () => {
  await Promise.all(['x', 'y', 'z'].map(id => setChatStyle(id, { icon: 'i-lucide-rocket', color: 'green' })))
  assert.deepEqual(Object.keys(await readChatStyles()).sort(), ['c', 'x', 'y', 'z'])
})

test('a corrupt file reads as empty and is moved aside', async () => {
  await writeFile(file, '{ nope', 'utf8')
  assert.deepEqual(await readChatStyles(), {})
  assert.equal(await readFile(`${file}.corrupt`, 'utf8'), '{ nope')
})

test('prototype-named chats have ordinary stored styles', async () => {
  const style = { icon: 'i-lucide-star', color: 'amber' } as const
  await setChatStyle('__proto__', style)
  const styles = await readChatStyles()
  assert.ok(Object.hasOwn(styles, '__proto__'))
  assert.deepEqual(styles.__proto__, style)
})
