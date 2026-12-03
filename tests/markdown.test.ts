import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseMarkdown } from '@comark/nuxt/parse'
import security from '@comark/nuxt/plugins/security'
import { markdownExternalLinks, markdownPropFilter, markdownSecurityOptions } from '../shared/markdown-security.ts'
import { mediaImagePlugin } from '../shared/media.ts'

async function parse(markdown: string) {
  const tree = await parseMarkdown(markdown, { plugins: [security(markdownSecurityOptions), markdownPropFilter, markdownExternalLinks, mediaImagePlugin] })
  return JSON.stringify(tree.nodes)
}

const unsafe = [
  '<img src=x onerror="alert(1)">',
  '<script>alert(1)</script>',
  '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
  '<object data=x></object>',
  '<form action="/api/pins"><input name=id></form>',
  '<svg onload="alert(1)"></svg>',
  '<details ontoggle="alert(1)">d</details>',
  '<div style="position:fixed;inset:0">fake</div>',
  '<a href="javascript:alert(1)">x</a>',
  '[go](javascript:alert(1))',
  '::div{as="UButton" label="Fake" to="javascript:alert(1)"}',
  '::div{:style="{\\"position\\":\\"fixed\\"}"}',
  '::div{v-bind:style="{\\"inset\\":0}"}',
  '<img srcset="data:image/svg+xml,x" src="x">'
]

test('model markdown cannot inject markup, handlers, styles or script URLs', async () => {
  for (const markdown of unsafe) {
    const output = await parse(markdown)
    // A URL only matters as an attribute value; the same text as prose is inert.
    for (const banned of ['onerror', 'ontoggle', 'onload', '<script', '<iframe', '<object', '<form', '<svg', 'position:fixed']) {
      assert.ok(!output.includes(banned), `${markdown} kept ${banned}: ${output}`)
    }
    assert.ok(!/:"(javascript|data|vbscript):/.test(output), `${markdown} kept a script URL: ${output}`)
    assert.ok(!output.includes('"as"'), `${markdown} kept a component override: ${output}`)
  }
})

test('ordinary markdown still renders', async () => {
  const output = await parse('# Title\n\n**bold** and <strong>html</strong>\n\n`code`')
  assert.match(output, /"h1"/)
  assert.match(output, /"strong"/)
  assert.match(output, /"code"/)
})

test('MEDIA image previews survive the real Markdown security pipeline', async () => {
  const output = await parse('MEDIA:/opt/data/cache/scratch/images/test-image.jpg')
  assert.match(output, /"img"/)
  assert.match(output, /"src":"\/api\/media\?path=%2Fopt%2Fdata%2Fcache%2Fscratch%2Fimages%2Ftest-image\.jpg"/)
})

test('web links open in a new tab; in-app and mailto links do not', async () => {
  const output = await parse('[web](https://example.com/a?b=1) and [mail](mailto:x@y.z) and [rel](/docs)')
  const link = (href: string) => output.slice(output.indexOf(`"href":"${href}"`))
  assert.match(link('https://example.com/a?b=1'), /"target":"_blank","rel":"noopener noreferrer"/)
  assert.doesNotMatch(link('mailto:x@y.z'), /"target"/)
  assert.doesNotMatch(link('/docs'), /"target"/)
  // Raw HTML links take the same treatment, and the URL policy still rejects script URLs.
  assert.match(await parse('<a href="http://example.com">x</a>'), /"target":"_blank"/)
  assert.doesNotMatch(await parse('<a href="javascript:alert(1)">x</a>'), /"target"/)
})
