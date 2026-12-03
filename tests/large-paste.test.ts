import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MAX_ATTACHMENTS } from '../shared/attachments.ts'
import { LARGE_PASTE_CHARS, pastedTextName, shouldAttachPaste } from '../shared/large-paste.ts'

const long = 'x'.repeat(LARGE_PASTE_CHARS + 1)

test('only text past the threshold becomes an attachment', () => {
  assert.equal(shouldAttachPaste('short', { existing: 0, attachable: true }), false)
  assert.equal(shouldAttachPaste('x'.repeat(LARGE_PASTE_CHARS), { existing: 0, attachable: true }), false)
  assert.equal(shouldAttachPaste(long, { existing: 0, attachable: true }), true)
})

test('a full tray or a disabled composer keeps the paste inline', () => {
  assert.equal(shouldAttachPaste(long, { existing: MAX_ATTACHMENTS, attachable: true }), false)
  assert.equal(shouldAttachPaste(long, { existing: 0, attachable: false }), false)
})

test('converted pastes are numbered text files', () => {
  assert.equal(pastedTextName(1), 'pasted-text-1.txt')
  assert.equal(pastedTextName(2), 'pasted-text-2.txt')
})
