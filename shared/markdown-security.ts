/**
 * Assistant text is model output and can echo anything a tool read, so raw HTML from the
 * markdown renderer is filtered. Shared with the test that runs the real parser.
 */
export const markdownSecurityOptions = {
  blockedTags: ['script', 'iframe', 'object', 'embed', 'style', 'link', 'meta', 'base', 'form', 'svg'],
  allowedProtocols: ['http', 'https', 'mailto']
}

// Attributes model output never needs: `as` picks any registered component, the rest allow
// UI redress or unexpectedly large/remote media.
const DROPPED_PROPS = new Set(['as', 'style', 'srcset', 'poster', 'to', 'url', 'favicon', 'action', 'formaction'])

function strip(nodes: unknown[]) {
  for (const node of nodes) {
    if (!Array.isArray(node)) continue
    const props = node[1]
    if (props && typeof props === 'object' && !Array.isArray(props)) {
      const record = props as Record<string, unknown>
      for (const key of Object.keys(record)) {
        // `:style`/`v-bind:style` reach the renderer as `style`; normalise before filtering.
        const name = key.replace(/^(:|v-bind:)/, '').toLowerCase()
        if (DROPPED_PROPS.has(name)) record[key] = undefined
      }
    }
    strip(node.slice(2))
  }
}

/** Runs after `security()`: same pass, minus the props it does not inspect. */
export const markdownPropFilter = {
  name: 'markdown-prop-filter',
  post(state: { tree: { nodes: unknown[] } }) {
    strip(state.tree.nodes)
  }
}

const WEB_URL = /^https?:\/\//i

/**
 * A chat answer is not a page: following a web link in place would replace the conversation
 * and lose the transcript, so every http(s) link opens in a new tab. The window opener is
 * cut as well, so the new document cannot reach back into the app. In-app and mailto links
 * keep their normal behaviour.
 */
function openInNewTab(nodes: unknown[]) {
  for (const node of nodes) {
    if (!Array.isArray(node)) continue
    if (typeof node[0] === 'string' && node[0].toLowerCase() === 'a') {
      const props = node[1]
      if (props && typeof props === 'object' && !Array.isArray(props)) {
        const record = props as Record<string, unknown>
        if (typeof record.href === 'string' && WEB_URL.test(record.href.trim())) {
          record.target = '_blank'
          record.rel = 'noopener noreferrer'
        }
      }
    }
    openInNewTab(node.slice(2))
  }
}

/** Pairs with `security()`: the URL policy still decides which links survive. */
export const markdownExternalLinks = {
  name: 'markdown-external-links',
  post(state: { tree: { nodes: unknown[] } }) {
    openInNewTab(state.tree.nodes)
  }
}
