import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseMarkdown } from '@comark/nuxt/parse'
import security from '@comark/nuxt/plugins/security'
import shiki from '@comark/nuxt/plugins/shiki'
import { markdownExternalLinks, markdownPropFilter, markdownSecurityOptions } from '../shared/markdown-security.ts'
import { mediaImagePlugin } from '../shared/media.ts'

async function parse(markdown: string) {
  const tree = await parseMarkdown(markdown, { plugins: [security(markdownSecurityOptions), markdownPropFilter, markdownExternalLinks, mediaImagePlugin] })
  return JSON.stringify(tree.nodes)
}

/** The real plugin list from `Comark.ts`, highlighter included. */
async function parseHighlighted(markdown: string) {
  const tree = await parseMarkdown(markdown, {
    plugins: [security(markdownSecurityOptions), markdownPropFilter, markdownExternalLinks, mediaImagePlugin, shiki({ languages: [] })]
  })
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

test('model HTML cannot borrow app styles, ids or focus', async () => {
  const overlay = await parseHighlighted('<div class="fixed inset-0 z-50 bg-black" id="app" style="display:flex">fake login</div>')
  assert.doesNotMatch(overlay, /"class"/, overlay)
  assert.doesNotMatch(overlay, /"id"/, overlay)
  assert.doesNotMatch(overlay, /"style"/, overlay)
  for (const markdown of [
    '<div tabindex="0" autofocus>d</div>',
    '<a href="https://example.com" ping="https://evil.example">x</a>',
    '<div :class="fixed">d</div>',
    '<div className="fixed">d</div>',
    '::div{class="fixed inset-0"}'
  ]) {
    const output = await parseHighlighted(markdown)
    assert.doesNotMatch(output, /"class"|"tabindex"|"autofocus"|"ping"|"className"/, `${markdown}: ${output}`)
  }
})

test('Shiki still styles fences after the prop filter runs', async () => {
  const output = await parseHighlighted('```ts\nconst x: number = 1\n```')
  assert.match(output, /"class":"shiki /, output)
  assert.match(output, /"style":"color:/, output)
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

test('every off-origin link opens in a new tab; in-app, mailto and relative ones do not', async () => {
  const output = await parse('[web](https://example.com/a?b=1) and [mail](mailto:x@y.z) and [rel](/docs) and [proto](//evil.example/x)')
  // Each link's own props: the window ends before the next node.
  const link = (href: string) => {
    const start = output.indexOf(`"href":"${href}"`)
    assert.ok(start >= 0, `${href} was dropped: ${output}`)
    return output.slice(start, output.indexOf('}', start) + 1)
  }
  assert.match(link('https://example.com/a?b=1'), /"target":"_blank","rel":"noopener noreferrer"/)
  assert.doesNotMatch(link('mailto:x@y.z'), /"target"/)
  // A model's file path is not an app route: the label stays, the navigation does not.
  assert.doesNotMatch(output, /"href":"\/docs"/)
  // Protocol-relative and backslash links are absolute, so the app must not navigate to them.
  assert.match(link('//evil.example/x'), /"target":"_blank","rel":"noopener noreferrer"/)
  assert.match(await parse('<a href="https:\\evil.example/y">x</a>'), /"target":"_blank"/)
  // Raw HTML links take the same treatment, and the URL policy still rejects script URLs.
  assert.match(await parse('<a href="http://example.com">x</a>'), /"target":"_blank"/)
  assert.match(await parse('<a href="//evil.example">x</a>'), /"target":"_blank"/)
  assert.doesNotMatch(await parse('<a href="javascript:alert(1)">x</a>'), /"target"/)
  // A bound href renders its JSON value, so it is judged as that plain href.
  const bound = await parse('<a :href=\'"https://evil.example"\'>x</a>')
  assert.match(bound, /"href":"https:\/\/evil\.example","target":"_blank"/)
  assert.doesNotMatch(bound, /":href"/)
  // Component syntax keeps attribute case; any spelling of href is the same link.
  for (const mdc of ['::a{HREF="https://evil.example"}\nx\n::', '::a{:HREF=\'"https://evil.example"\'}\nx\n::']) {
    const out = await parse(mdc)
    assert.match(out, /"href":"https:\/\/evil\.example","target":"_blank"/, out)
  }
  // A binding beside a plain href must not leave a key that blanks the href at render.
  const mixed = await parse('<a href="https://example.com" :href="url">x</a>')
  assert.match(mixed, /"href":"https:\/\/example\.com","target":"_blank"/)
  assert.doesNotMatch(mixed, /":href"/)
  // Unwrapping happens after the URL policy: a bound script URL must still be gone.
  for (const html of ['<a :href=\'"javascript:alert(1)"\'>x</a>', '<a v-bind:href=\'"javascript:alert(1)"\'>x</a>']) {
    assert.doesNotMatch(await parse(html), /javascript/i)
  }
})

test('model file paths stay text; real app routes keep their link', async () => {
  const output = await parse('[report](/home/me/report.md) and [notes](~/notes.md) and [chat](/chat/abc) and [top](/) and [frag](#section)')
  assert.doesNotMatch(output, /"href":"\/home\/me\/report\.md"/)
  assert.doesNotMatch(output, /"href":"~\/notes\.md"/)
  assert.doesNotMatch(output, /"href":"\/~\/notes\.md"/)
  assert.match(output, /"href":"\/chat\/abc"/)
  assert.doesNotMatch(output.slice(output.indexOf('"href":"/chat/abc"')), /"target"/)
  assert.match(output, /"href":"\/"/)
  assert.match(output, /"href":"#section"/)
  // The labels survive so a reader can still see what the model meant to point at.
  assert.match(output, /"report"/)
  assert.match(output, /"notes"/)
})
