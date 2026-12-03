import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES } from '../shared/attachments.ts'
import { LARGE_PASTE_CHARS, pastedTextName, shouldAttachPaste } from '../shared/large-paste.ts'

const long = 'x'.repeat(LARGE_PASTE_CHARS + 1)

test('only text past the threshold becomes an attachment', () => {
  assert.equal(shouldAttachPaste('short', { existing: 0, attachable: true }), false)
  assert.equal(shouldAttachPaste('x'.repeat(LARGE_PASTE_CHARS), { existing: 0, attachable: true }), false)
  assert.equal(shouldAttachPaste(long, { existing: 0, attachable: true }), true)
})

test('a paste past the attachment size limit stays inline instead of being swallowed', () => {
  // Four-byte characters: the byte size passes MAX_ATTACHMENT_BYTES long before the char cap.
  const huge = '😀'.repeat(Math.ceil(MAX_ATTACHMENT_BYTES / 4) + 1)
  assert.equal(new TextEncoder().encode(huge).length > MAX_ATTACHMENT_BYTES, true)
  assert.equal(shouldAttachPaste(huge, { existing: 0, attachable: true }), false)
})

test('a full tray or a disabled composer keeps the paste inline', () => {
  assert.equal(shouldAttachPaste(long, { existing: MAX_ATTACHMENTS, attachable: true }), false)
  assert.equal(shouldAttachPaste(long, { existing: 0, attachable: false }), false)
})

test('converted pastes are numbered text files', () => {
  assert.equal(pastedTextName(1), 'pasted-text-1.txt')
  assert.equal(pastedTextName(2), 'pasted-text-2.txt')
})
