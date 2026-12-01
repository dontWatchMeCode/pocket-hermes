// Serve the app, then: MEDIA_TEST_URL=http://127.0.0.1:3310 node tests/media-fallback.browser.mjs
// Mock mode: no prompts or files are sent to the gateway.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const session = `media-fallback-${process.pid}`
const origin = process.env.MEDIA_TEST_URL ?? 'http://127.0.0.1:3310'
const temp = mkdtempSync('/tmp/opencode/hermes-media-')
const browser = (...args) => execFileSync('agent-browser', ['--session', session, ...args], { encoding: 'utf8' })
const check = (expression, message) => assert.equal(browser('eval', expression).trim(), 'true', message)

try {
  browser('--args', '--no-sandbox', 'open', `${origin}/chat/demo?mock=1`)
  browser('wait', '[data-testid=media-fallback]')
  browser('wait', '--fn', `!!document.querySelector('[data-testid=media-fallback] svg path')`)
  check(
    `document.querySelector('[data-testid=media-fallback]').getAttribute('aria-label') === 'test-image.jpg — image unavailable'`,
    'Broken reply images must have an accessible, labelled fallback'
  )
  browser('set', 'viewport', '390', '844')
  check('document.documentElement.scrollWidth <= innerWidth', 'Fallback must fit on mobile')

  const broken = join(temp, 'broken-preview.png')
  writeFileSync(broken, 'not a decodable image')
  browser('upload', '[data-testid=composer-file-input]', broken)
  browser('wait', '--fn', `!!document.querySelector('[data-testid=composer-attachments] svg')`)
  check(
    `document.querySelector('[data-testid=composer-attachments]').textContent.includes('broken-preview.png') &&
     !document.querySelector('[data-testid=composer-attachments] img')`,
    'Undecodable request previews must keep their filename and replace the image with an icon'
  )
  browser('upload', '[data-testid=composer-file-input]', fileURLToPath(new URL('../public/icon-192.png', import.meta.url)))
  browser('wait', '--fn', `!!document.querySelector('[data-testid=composer-attachments] img')?.naturalWidth`)
  console.log('Media fallback browser checks passed.')
} finally {
  try {
    browser('close')
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
