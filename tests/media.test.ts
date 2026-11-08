import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { parseMarkdown } from '@comark/nuxt/parse'
import { isImageMediaPath, mediaImagePlugin } from '../shared/media.ts'
import { readMediaImage, withMediaRead } from '../server/utils/media.ts'

async function images(text: string): Promise<Array<{ src: string, alt: string }>> {
  const tree = await parseMarkdown(text, { plugins: [mediaImagePlugin] })
  const result: Array<{ src: string, alt: string }> = []
  function walk(nodes: unknown[]) {
    for (const node of nodes) {
      if (!Array.isArray(node)) continue
      if (node[0] === 'img') result.push(node[1])
      else walk(node.slice(2))
    }
  }
  walk(tree.nodes)
  return result
}

test('Hermes MEDIA image markers become same-origin previews without changing the transcript', async () => {
  const text = 'Here it is:\n\nMEDIA:/opt/data/cache/scratch/images/test-image.jpg'
  assert.equal((await images(text))[0]?.src, '/api/media?path=%2Fopt%2Fdata%2Fcache%2Fscratch%2Fimages%2Ftest-image.jpg')
  assert.match((await images('MEDIA:"/opt/data/cache/a b.png"'))[0]!.src, /a%20b\.png/)
  assert.match((await images('MEDIA:~/cache/a.png'))[0]!.src, /path=~%2Fcache%2Fa\.png/)
})

test('media markers inside code and non-image markers remain literal', async () => {
  for (const text of [
    '```text\nMEDIA:/opt/data/cache/a.png\n```',
    '~~~\nMEDIA:/opt/data/cache/a.png\n~~~',
    '    MEDIA:/opt/data/cache/a.png',
    '`MEDIA:/opt/data/cache/a.png`',
    '`line\nMEDIA:/opt/data/cache/a.png\nend`',
    'MEDIA:/opt/data/cache/a.pdf',
    'MEDIA:https://example.com/a.png'
  ]) assert.deepEqual(await images(text), [])
})

test('parentheses in image filenames and CRLF markers survive Markdown parsing', async () => {
  for (const name of ['a).png', 'a(.png', 'a (1).png']) {
    const path = `/opt/data/cache/${name}`
    const image = (await images(`MEDIA:${path}\r\n`))[0]!
    assert.equal(image.alt, name)
    assert.equal(new URL(image.src, 'http://localhost').searchParams.get('path'), path)
  }
})

test('standalone MEDIA lines work after inline markup, without interpreting inline fragments', async () => {
  for (const label of ['**Image:**', '`Image:`', '[Image](https://example.com)']) {
    assert.equal((await images(`${label}\nMEDIA:/opt/data/cache/a.png`)).length, 1)
    assert.equal((await images(`${label}MEDIA:/opt/data/cache/a.png`)).length, 0)
    assert.equal((await images(`MEDIA:/opt/data/cache/a.png${label}`)).length, 0)
  }
})

test('hard line breaks before and after MEDIA are genuine line boundaries', async () => {
  for (const text of [
    '**Image:**  \nMEDIA:/opt/data/cache/a.png',
    'MEDIA:/opt/data/cache/a.png  \n**End**',
    '**Image:**\\\nMEDIA:/opt/data/cache/a.png',
    'MEDIA:/opt/data/cache/a.png\\\n**End**',
    '**Image:**<br>MEDIA:/opt/data/cache/a.png',
    'MEDIA:/opt/data/cache/a.png<br>**End**'
  ]) assert.equal((await images(text)).length, 1)
})

test('image paths refuse URLs, SVG, credentials and control characters', () => {
  for (const path of ['https://example.com/a.png', '//example.com/a.png', '/opt/data/.env', '/a.svg', '/a\n.png', ['a.png']]) {
    assert.equal(isImageMediaPath(path), false)
  }
  assert.equal(isImageMediaPath('/opt/data/cache/a.png'), true)
})

test('media proxy decodes only raster-image data URLs', async () => {
  const bytes = Buffer.from([0xff, 0xd8, 0xff])
  const result = await readMediaImage(Response.json({ data_url: `data:image/jpeg;base64,${bytes.toString('base64')}` }))
  assert.equal(result.mime, 'image/jpeg')
  assert.deepEqual(result.bytes, bytes)
  for (const data_url of ['data:image/svg+xml;base64,PHN2Zz4=', 'https://example.com/a.png', 'data:text/html;base64,PHNjcmlwdD4=']) {
    await assert.rejects(readMediaImage(Response.json({ data_url })), /Invalid image response/)
  }
})

test('media proxy cancels oversized upstream responses', async () => {
  let cancelled = false
  const response = new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)) },
    cancel() { cancelled = true }
  }))
  await assert.rejects(readMediaImage(response), /too large/)
  assert.equal(cancelled, true)
})

test('media proxy refuses missing bodies and malformed JSON', async () => {
  await assert.rejects(readMediaImage(new Response(null)), /Missing image response/)
  await assert.rejects(readMediaImage(new Response('not json')), SyntaxError)
  await assert.rejects(readMediaImage(Response.json({})), /Invalid image response/)
})

test('image reads bound concurrency and queue size, and release slots after failure', async () => {
  const release: Array<() => void> = []
  let active = 0
  let peak = 0
  const reads = Array.from({ length: 17 }, (_, index) => withMediaRead(async () => {
    active++
    peak = Math.max(peak, active)
    await new Promise<void>((resolve) => {
      release.push(resolve)
    })
    active--
    if (index === 1) throw new Error('queued read failed')
  }).catch(error => error))
  await assert.rejects(withMediaRead(async () => {}), { statusCode: 429 })
  for (let index = 0; index < 17; index++) {
    release[index]!()
    // Allow the next queued reader to acquire the released slot.
    await setImmediate()
  }
  await Promise.all(reads)
  assert.equal(peak, 1)
  assert.equal(active, 0)
  assert.equal(await withMediaRead(async () => 'recovered'), 'recovered')
})
