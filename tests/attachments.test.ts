import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  attachmentDisplayName,
  attachmentKind,
  attachmentLabel,
  attachmentRejectReason,
  attachmentRequest,
  base64Bytes,
  formatBytes,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_DATA_URL,
  MAX_ATTACHMENTS,
  messageAttachments,
  userRowText,
  promptWithAttachments,
  sanitizeAttachmentName,
  isUploadPath,
  stagedDeletionPlan
} from '../shared/attachments.ts'
import { gatewayRequest, MUTATION_METHODS } from '../server/utils/gateway-policy.ts'

const base64For = (bytes: number) => 'A'.repeat(Math.ceil(bytes / 3) * 4)

test('images and files are told apart by mime type', () => {
  assert.equal(attachmentKind('image/png'), 'image')
  assert.equal(attachmentKind('IMAGE/WEBP'), 'image')
  assert.equal(attachmentKind('application/pdf'), 'file')
  assert.equal(attachmentKind(''), 'file')
})

test('the picker refuses oversized, empty, unsafe and surplus files', () => {
  assert.equal(attachmentRejectReason({ name: 'a.txt', size: 1, type: 'text/plain' }, 0), null)
  assert.equal(attachmentRejectReason({ name: 'ok.pdf', size: 10, type: 'application/pdf' }, 1), null)
  assert.match(attachmentRejectReason({ name: 'big.bin', size: MAX_ATTACHMENT_BYTES + 1, type: '' }, 0) ?? '', /larger than 16 MiB/)
  assert.match(attachmentRejectReason({ name: 'empty.txt', size: 0, type: 'text/plain' }, 0) ?? '', /empty/)
  assert.match(attachmentRejectReason({ name: 'one.txt', size: 1, type: '' }, MAX_ATTACHMENTS) ?? '', /at most 4/)
  assert.match(attachmentRejectReason({ name: '../etc/passwd', size: 1, type: '' }, 0) ?? '', /cannot store/)
  assert.match(attachmentRejectReason({ name: 'x'.repeat(121), size: 1, type: '' }, 0) ?? '', /too long/)
  // Exactly at the cap is allowed; one byte over is not.
  assert.equal(attachmentRejectReason({ name: 'edge.bin', size: MAX_ATTACHMENT_BYTES, type: '' }, 0), null)
  // The chip, the staged file and the RPC all use this spelling.
  assert.equal(sanitizeAttachmentName('a/b\\c.txt'), 'a-b-c.txt')
  assert.equal(sanitizeAttachmentName('..'), 'file')
  assert.equal(sanitizeAttachmentName('report..final.pdf'), 'report.final.pdf')
  assert.equal(sanitizeAttachmentName('报告.pdf'), '报告.pdf')
})

test('prompt text puts attachment references before what the user typed', () => {
  assert.equal(promptWithAttachments('look at this', ['@file:attachments/a.png', '[User attached image: b.png]']), '@file:attachments/a.png\n[User attached image: b.png]\n\nlook at this')
  assert.equal(promptWithAttachments('only text', []), 'only text')
  assert.equal(promptWithAttachments('', ['@file:attachments/a.png']), '@file:attachments/a.png')
  assert.equal(promptWithAttachments('  ', []), '')
  assert.equal(attachmentLabel([{ name: 'a' }, { name: 'b' }]), 'a, b')
})

test('decoded data-URL size is measured, not the character count', () => {
  assert.equal(base64Bytes('data:text/plain;base64,aGVsbG8='), 5)
  assert.equal(base64Bytes('AAAA'), 3)
  assert.equal(base64Bytes('AA=='), 1)
})

const STAGED = '/opt/data/uploads/pwa-00000000-0000-4000-8000-000000000000-notes.txt'

test('the client asks for the right attach RPC', () => {
  const image = attachmentRequest('image', 'rt-1', 'shot.png', STAGED)
  assert.equal(image.method, 'image.attach')
  assert.deepEqual(image.params, { session_id: 'rt-1', path: STAGED })
  const file = attachmentRequest('file', 'rt-1', 'notes.txt', STAGED)
  assert.equal(file.method, 'file.attach')
  assert.deepEqual(file.params, { session_id: 'rt-1', name: 'notes.txt', path: STAGED })
})

test('staged upload paths follow one grammar', () => {
  assert.equal(isUploadPath(STAGED), true)
  assert.equal(isUploadPath('/opt/data/uploads/other.txt'), false)
  assert.equal(isUploadPath('/etc/passwd'), false)
  assert.equal(isUploadPath('junk/uploads/pwa-00000000-0000-4000-8000-000000000000-x'), false)
  assert.equal(isUploadPath('/opt/data/%2f/uploads/pwa-00000000-0000-4000-8000-000000000000-x'), false)
  assert.equal(isUploadPath('/opt/data/uploads/pwa-00000000-0000-4000-8000-000000000000-../x'), false)
  assert.equal(isUploadPath('/opt/data/uploads/pwa-00000000-0000-4000-8000-000000000000-report..final.pdf'), true)
})

test('sizes stay readable on a phone', () => {
  assert.equal(formatBytes(900), '900 B')
  assert.equal(formatBytes(2048), '2 KB')
  assert.equal(formatBytes(3 * 1024 * 1024), '3.0 MB')
  assert.equal(formatBytes(12 * 1024 * 1024), '12 MB')
})

test('the data-url cap leaves headroom over an exact 16 MiB file', () => {
  assert.ok(MAX_ATTACHMENT_DATA_URL > base64For(MAX_ATTACHMENT_BYTES).length)
})

test('the sweep skips unknown mtimes and deletes only old or surplus files', () => {
  const now = 1_800_000_000_000
  const uuid = '00000000-0000-4000-8000-000000000000'
  const path = (name: string) => `/opt/data/uploads/pwa-${uuid}-${name}`
  const plan = stagedDeletionPlan([
    { path: path('old.txt'), mtime: now / 1000 - 8 * 24 * 3600 },
    { path: path('fresh.txt'), mtime: now / 1000 },
    { path: path('millis.txt'), mtime: now - 60_000 },
    { path: path('unknown.txt') },
    { path: path('iso.txt'), mtime: '2026-01-01T00:00:00Z' }
  ], now, 7 * 24 * 3600 * 1000, 10)
  assert.deepEqual(plan, [path('old.txt')])
  // A full directory drops the oldest first.
  const capped = stagedDeletionPlan([
    { path: path('a.txt'), mtime: now / 1000 - 30 },
    { path: path('b.txt'), mtime: now / 1000 - 20 },
    { path: path('c.txt'), mtime: now / 1000 - 10 }
  ], now, 7 * 24 * 3600 * 1000, 2)
  assert.deepEqual(capped, [path('a.txt')])
})

test('the proxy accepts staged paths but not unsafe or foreign ones', () => {
  const valid = gatewayRequest({
    jsonrpc: '2.0',
    id: 1,
    method: 'file.attach',
    params: { session_id: 'ses_1', name: 'notes.txt', path: STAGED }
  })
  assert.equal(valid.method, 'file.attach')

  const image = gatewayRequest({
    jsonrpc: '2.0',
    id: 2,
    method: 'image.attach',
    params: { session_id: 'ses_1', path: STAGED }
  })
  assert.equal(image.method, 'image.attach')

  for (const [method, params] of [
    ['file.attach', { session_id: 'ses_1', name: 'notes.txt', path: '/etc/passwd' }],
    ['file.attach', { session_id: 'ses_1', name: '../escape.txt', path: STAGED }],
    ['file.attach', { session_id: 'ses_1', name: 'x'.repeat(256), path: STAGED }],
    ['file.attach', { session_id: 'ses_1', name: 'notes.txt', path: STAGED, data_url: 'data:;base64,aGk=' }],
    ['image.attach', { session_id: 'ses_1', path: '/opt/data/images/shot.png' }],
    ['image.attach_bytes', { session_id: 'ses_1', filename: 'shot.png', content_base64: 'AAAA' }]
  ] as const) {
    assert.throws(() => gatewayRequest({ jsonrpc: '2.0', id: 3, method, params }))
  }

  assert.ok(MUTATION_METHODS.includes('file.attach'))
  assert.ok(MUTATION_METHODS.includes('image.attach'))
  assert.ok(MUTATION_METHODS.includes('image.detach'))
})

test('a stored image row splits into its text and image refs', () => {
  const stored = '[User attached image: pwa-39909e58-fa34-494f-8edb-982430b9712f-Shot 1.png]\n\nwhats on this image\n@image:`/opt/data/uploads/pwa-39909e58-fa34-494f-8edb-982430b9712f-Shot 1.png`\n[screenshot]'
  assert.deepEqual(messageAttachments(stored), {
    text: 'whats on this image',
    images: ['/opt/data/uploads/pwa-39909e58-fa34-494f-8edb-982430b9712f-Shot 1.png'],
    files: []
  })
  assert.deepEqual(messageAttachments('two\n@image:/a.png\n@image:"/b `x`.png"\n[screenshot detail=high]\n[screenshot]').images, ['/a.png', '/b `x`.png'])
})

test('leading file refs lift out; placeholders stay without an image', () => {
  assert.deepEqual(messageAttachments('@file:`/opt/data/uploads/a b.txt`\n@file:/c.md\n\nread these'), {
    text: 'read these', images: [], files: ['/opt/data/uploads/a b.txt', '/c.md']
  })
  assert.deepEqual(messageAttachments('see @file:/x.txt\n[screenshot]'), { text: 'see @file:/x.txt\n[screenshot]', images: [], files: [] })
})

test('a local row round-trips through the stored shape', () => {
  const row = userRowText('look', ['@file:/a.txt'], ['/opt/data/uploads/pwa-x-my shot.png', '/b.png'])
  assert.equal(row, '@file:/a.txt\n\nlook\n@image:`/opt/data/uploads/pwa-x-my shot.png`\n@image:/b.png')
  assert.deepEqual(messageAttachments(row), { text: 'look', images: ['/opt/data/uploads/pwa-x-my shot.png', '/b.png'], files: ['/a.txt'] })
})

test('staged names drop their uuid prefix', () => {
  assert.equal(attachmentDisplayName('/opt/data/uploads/pwa-39909e58-fa34-494f-8edb-982430b9712f-Shot 1.png'), 'Shot 1.png')
  assert.equal(attachmentDisplayName('/tmp/plain.png'), 'plain.png')
})
