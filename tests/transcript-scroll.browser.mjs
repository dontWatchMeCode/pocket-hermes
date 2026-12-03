// Serve the app, then: SCROLL_TEST_URL=http://127.0.0.1:3310 node tests/transcript-scroll.browser.mjs
// Only mock transcripts are mutated; no gateway writes.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

const session = `transcript-scroll-${process.pid}`
const origin = process.env.SCROLL_TEST_URL ?? 'http://127.0.0.1:3310'
const browser = (...args) => execFileSync('agent-browser', ['--session', session, ...args], { encoding: 'utf8' })
const check = expression => assert.equal(browser('eval', expression).trim(), 'true')
function mockAction(name) {
  browser('find', 'role', 'button', 'click', '--name', 'Mock controls')
  browser('wait', '--text', name)
  browser('find', 'role', 'button', 'click', '--name', name)
  browser('press', 'Escape')
}

try {
  browser('--args', '--no-sandbox', 'open', `${origin}/chat/demo?mock=1`)
  browser('wait', '[data-testid=media-fallback]')
  browser('wait', '--fn', `(() => {
    const v = document.querySelector('.chat-viewport');
    return Math.abs(v.scrollTop - (v.scrollHeight - v.clientHeight)) < 2;
  })()`)
  mockAction('Long transcript')
  browser('wait', '--text', 'Result 200:')
  browser('wait', '--fn', `document.querySelectorAll('[data-row-key][data-parked="true"]').length > 500`)
  check(`document.querySelectorAll('[data-row-key][data-parked="false"]').length < 60`)
  check(`[...document.querySelectorAll('[data-row-key][data-parked="true"]')].every(e => e.getBoundingClientRect().height > 0 && [...e.children].every(c => c.classList.contains('sr-only')))`)
  // Read an older range rather than the live edge.
  browser('eval', `(() => {
    const v = document.querySelector('.chat-viewport');
    v.dispatchEvent(new WheelEvent('wheel'));
    v.scrollTop -= 1800;
  })()`)
  browser('wait', '250') // Let newly entered rows restore their measured content.
  browser('eval', `(() => {
    const v = document.querySelector('.chat-viewport');
    const top = v.getBoundingClientRect().top;
    const row = [...v.querySelectorAll('[data-row-key]')].find(e => e.getBoundingClientRect().top >= top);
    window.__reading = { key: row.dataset.rowKey, top: row.getBoundingClientRect().top };
  })()`)
  mockAction('Prepend older history')
  browser('wait', '--fn', `(() => {
    const row = [...document.querySelectorAll('[data-row-key]')].find(e => e.dataset.rowKey === window.__reading.key);
    return row && Math.abs(row.getBoundingClientRect().top - window.__reading.top) < 2;
  })()`)
  browser('wait', '--fn', `document.querySelectorAll('[data-row-key][data-parked="false"]').length < 60`)

  // At the very top browsers don't anchor; the reader must still stay on the same row
  // while the older page lands above it (not be shown the new page's first message).
  // The hold carries the first text/activity row, never a group header. The page ends on a
  // call, so it joins the first group: that header's row (its DOM node) must survive.
  browser('eval', `(() => {
    const v = document.querySelector('.chat-viewport');
    v.dispatchEvent(new WheelEvent('wheel'));
    v.scrollTop = 0;
  })()`)
  browser('wait', '250')
  browser('eval', `(() => {
    const v = document.querySelector('.chat-viewport');
    const row = v.querySelector('[data-row-type="text"], [data-row-type="activity"]');
    window.__reading = { key: row.dataset.rowKey, top: row.getBoundingClientRect().top };
    window.__header = v.querySelector('[data-row-type="group"]');
    window.__headerKey = window.__header.dataset.rowKey;
    window.__used = () => Number(window.__header.textContent.match(/Used (\\d+)/)?.[1]);
    window.__headerCalls = window.__used();
  })()`)
  mockAction('Prepend older history')
  browser('wait', '1600') // Past the hold window, so late Markdown layout is included.
  check(`(() => {
    const v = document.querySelector('.chat-viewport');
    const row = [...document.querySelectorAll('[data-row-key]')].find(e => e.dataset.rowKey === window.__reading.key);
    return v.scrollTop > 1000 && row && Math.abs(row.getBoundingClientRect().top - window.__reading.top) < 2 &&
      window.__header.isConnected && window.__header.dataset.rowKey === window.__headerKey &&
      window.__used() > window.__headerCalls;
  })()`)

  // Open a group and tool, unmount them by scrolling away, then return.
  browser('eval', `document.querySelector('.chat-viewport').scrollTop += 4000`)
  browser('wait', '[data-testid=activity-chain] button')
  browser('eval', `(() => {
    const group = document.querySelector('[data-testid=activity-chain] button');
    group.scrollIntoView({ block: 'center' });
    group.click();
  })()`)
  browser('wait', '[data-testid=tool-activity] summary')
  browser('eval', `document.querySelector('[data-testid=tool-activity] summary').click()`)
  browser('wait', '--fn', `!!document.querySelector('[data-testid=tool-activity][open]')`)
  browser('eval', `(() => {
    const row = document.querySelector('[data-testid=tool-activity][open]').closest('[data-row-key]');
    window.__detailKey = row.dataset.rowKey;
    window.__detailHeight = row.getBoundingClientRect().height;
    window.__detailOffset = document.querySelector('.chat-viewport').scrollTop;
    document.querySelector('.chat-viewport').scrollTop = 0;
  })()`)
  browser('wait', '--fn', `[...document.querySelectorAll('[data-row-key]')].some(e => e.dataset.rowKey === window.__detailKey && e.dataset.parked === 'true')`)
  check(`(() => {
    const row = [...document.querySelectorAll('[data-row-key]')].find(e => e.dataset.rowKey === window.__detailKey);
    return Math.abs(row.getBoundingClientRect().height - window.__detailHeight) < 1;
  })()`)
  browser('eval', `document.querySelector('.chat-viewport').scrollTop = window.__detailOffset`)
  browser('wait', '--fn', `[...document.querySelectorAll('[data-row-key]')].some(e => e.dataset.rowKey === window.__detailKey && e.querySelector('details[open]'))`)
  browser('set', 'viewport', '390', '844')
  browser('wait', '--fn', `[...document.querySelectorAll('[data-row-key]')].some(e => e.dataset.rowKey === window.__detailKey && e.querySelector('details[open]'))`)
  check('document.documentElement.scrollWidth <= innerWidth')
  mockAction('Simulate a streaming turn')
  // Input at the live edge that scrolls nothing (a click, a downward wheel) keeps following.
  browser('wait', '--text', 'Checking the stream.')
  browser('eval', `(() => {
    const v = document.querySelector('.chat-viewport');
    v.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    v.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 }));
    v.querySelector('[data-row-key]:last-child').click();
  })()`)
  browser('wait', '--text', 'And a fourth')
  browser('wait', '--fn', `(() => {
    const v = document.querySelector('.chat-viewport');
    const last = v.querySelector('[data-row-key]:last-child');
    return v.scrollHeight - v.clientHeight - v.scrollTop <= 32 &&
      last.getBoundingClientRect().bottom <= v.getBoundingClientRect().bottom + 1;
  })()`)
  mockAction('Stop the simulated turn')
  mockAction('Simulate a streaming turn')
  browser('eval', `(() => {
    const v = document.querySelector('.chat-viewport');
    v.dispatchEvent(new WheelEvent('wheel'));
    v.scrollTop -= 1200;
  })()`)
  browser('wait', '250')
  browser('eval', `(() => {
    const v = document.querySelector('.chat-viewport'), top = v.getBoundingClientRect().top;
    const row = [...v.querySelectorAll('[data-row-key]')].find(e => e.getBoundingClientRect().top >= top);
    window.__reading = { key: row.dataset.rowKey, top: row.getBoundingClientRect().top };
  })()`)
  // An older page landing while the turn streams below must not move the reader either.
  mockAction('Prepend older history')
  browser('wait', '1800') // Let the mock's four 400 ms streaming steps complete offscreen.
  check(`(() => {
    const row = [...document.querySelectorAll('[data-row-key]')].find(e => e.dataset.rowKey === window.__reading.key);
    return row && Math.abs(row.getBoundingClientRect().top - window.__reading.top) < 2;
  })()`)
  mockAction('Stop the simulated turn')
  console.log('Measured transcript browser checks passed.')
} catch (error) {
  console.error(browser('eval', `(() => {
    const v = document.querySelector('.chat-viewport');
    return { top: v?.scrollTop, max: v ? v.scrollHeight - v.clientHeight : null,
      rows: [...document.querySelectorAll('[data-row-key]')].map(e => e.dataset.rowKey) };
  })()`))
  throw error
} finally {
  browser('close')
}
