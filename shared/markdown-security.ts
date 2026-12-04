/**
 * Assistant text is model output and can echo anything a tool read, so raw HTML from the
 * markdown renderer is filtered. Shared with the test that runs the real parser.
 */
export const markdownSecurityOptions = {
  blockedTags: ['script', 'iframe', 'object', 'embed', 'style', 'link', 'meta', 'base', 'form', 'svg'],
  allowedProtocols: ['http', 'https', 'mailto']
}

// Attributes model output never needs: `as` picks any registered component, `class` borrows
// app styles (a `fixed inset-0` div is a full-screen fake overlay), `id` can be a CSS/DOM
// target, and the rest allow focus stealing, UI redress or unexpectedly large/remote media.
// Highlighter classes are added by the Shiki plugin after this pass, so fences keep theirs.
const DROPPED_PROPS = new Set([
  'as',
  'class',
  'classname',
  'id',
  'style',
  'tabindex',
  'autofocus',
  'ping',
  'srcset',
  'poster',
  'to',
  'url',
  'favicon',
  'action',
  'formaction'
])

type Props = Record<string, unknown>

/** Depth-first visit of every element's tag name and props; text nodes are skipped. */
function walk(nodes: unknown[], visit: (tag: string, props: Props) => void) {
  for (const node of nodes) {
    if (!Array.isArray(node)) continue
    const props = node[1]
    if (typeof node[0] === 'string' && props && typeof props === 'object' && !Array.isArray(props)) {
      visit(node[0].toLowerCase(), props as Props)
    }
    walk(node.slice(2), visit)
  }
}

/** `:style`, `@click` and `v-bind:style` reach the DOM as `style` and `onclick`. */
function attributeName(key: string): string {
  const bare = key.replace(/^(:|@|v-bind:|v-on:)/, '').toLowerCase()
  return /^(@|v-on:)/.test(key) ? `on${bare}` : bare
}

function dropProps(_tag: string, props: Props) {
  for (const key of Object.keys(props)) {
    const name = attributeName(key)
    // Deleted, not set to undefined: the renderer would still apply an undefined binding key.
    if (DROPPED_PROPS.has(name) || name.startsWith('on')) Reflect.deleteProperty(props, key)
  }
}

/** Runs after `security()`: same pass, minus the props it does not inspect. */
export const markdownPropFilter = {
  name: 'markdown-prop-filter',
  post(state: { tree: { nodes: unknown[] } }) {
    walk(state.tree.nodes, dropProps)
  }
}

/** The origin in-app links resolve against: any other origin is an external site. */
const APP_ORIGIN = 'https://app.invalid'

/**
 * Browsers read `\` as `/` in an absolute URL and tolerate one slash or none after the
 * scheme, so `https:\host` and `https:host` both open `https://host`. Resolve them that way.
 */
function absoluteHref(href: string): string {
  const clean = href.trim().replace(/\\/g, '/')
  const scheme = /^(https?):(?!\/\/)/i.exec(clean)
  return scheme ? `${scheme[1]}://${clean.slice(scheme[0].length).replace(/^\/+/, '')}` : clean
}

/**
 * A chat answer is not a page: following a web link in place would replace the conversation
 * and lose the transcript, so every http(s) link opens in a new tab. The window opener is
 * cut as well, so the new document cannot reach back into the app. In-app and mailto links
 * keep their normal behaviour.
 */
function externalLink(tag: string, props: Props) {
  if (tag !== 'a') return
  // Component syntax keeps attribute case (`HREF`), and a bound `:href` renders its JSON
  // value: fold every spelling into one plain `href` so it is judged as what it becomes.
  for (const key of Object.keys(props)) {
    if (attributeName(key) !== 'href' || key === 'href') continue
    const raw = props[key]
    Reflect.deleteProperty(props, key)
    if (typeof raw !== 'string') continue
    if (!/^(:|v-bind:)/i.test(key)) {
      props.href = raw
      continue
    }
    try {
      const value: unknown = JSON.parse(raw)
      if (typeof value === 'string') props.href = value
    } catch { /* not JSON: an expression the renderer cannot resolve to a URL */ }
  }
  if (typeof props.href !== 'string') return
  let url: URL
  try {
    url = new URL(absoluteHref(props.href), APP_ORIGIN)
  } catch {
    return
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return
  if (url.origin === APP_ORIGIN) {
    // A model's file paths (`/home/…`, `~/notes.md`) resolve in-app but are not app routes:
    // following one would client-route the conversation view into a 404. Only real routes
    // stay clickable; the label text survives either way.
    if (url.pathname === '/' || url.pathname.startsWith('/chat/')) return
    Reflect.deleteProperty(props, 'href')
    return
  }
  props.target = '_blank'
  props.rel = 'noopener noreferrer'
}

/** Pairs with `security()`: the URL policy still decides which links survive. */
export const markdownExternalLinks = {
  name: 'markdown-external-links',
  post(state: { tree: { nodes: unknown[] } }) {
    walk(state.tree.nodes, externalLink)
  }
}
