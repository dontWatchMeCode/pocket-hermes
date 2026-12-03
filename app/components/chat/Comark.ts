import security from '@comark/nuxt/plugins/security'
import shiki from '@comark/nuxt/plugins/shiki'
import html from '@shikijs/langs/html'
import css from '@shikijs/langs/css'
import python from '@shikijs/langs/python'
import sql from '@shikijs/langs/sql'
import go from '@shikijs/langs/go'
import rust from '@shikijs/langs/rust'
import java from '@shikijs/langs/java'
import c from '@shikijs/langs/c'
import cpp from '@shikijs/langs/cpp'
import ruby from '@shikijs/langs/ruby'
import php from '@shikijs/langs/php'
import swift from '@shikijs/langs/swift'
import kotlin from '@shikijs/langs/kotlin'
import diff from '@shikijs/langs/diff'
import dockerfile from '@shikijs/langs/dockerfile'
import xml from '@shikijs/langs/xml'
import toml from '@shikijs/langs/toml'
import graphql from '@shikijs/langs/graphql'
import jsx from '@shikijs/langs/jsx'
import { markdownExternalLinks, markdownPropFilter, markdownSecurityOptions } from '~~/shared/markdown-security'
import { mediaImagePlugin } from '~~/shared/media'
import MarkdownImage from './MarkdownImage.vue'

export default defineMarkdownComponent({
  name: 'ChatComark',
  components: { img: MarkdownImage },
  plugins: [
    // Assistant text is model output and may echo injected tool results, so raw HTML is
    // filtered: no active tags, no event handlers, no javascript: or data: URLs.
    security(markdownSecurityOptions),
    markdownPropFilter,
    markdownExternalLinks,
    mediaImagePlugin,
    shiki({
      // Last on purpose: it adds the `shiki` classes and token styles after the prop filter
      // has stripped author-supplied `class`/`style` from the same nodes.
      // Comark still registers its own defaults (vue, tsx, svelte, javascript, typescript,
      // bash/shell, json, yaml, astro, and `md`/`markdown` via its `mdc` language) when
      // `languages` is set; these are the extras it does not carry.
      languages: [html, css, python, sql, go, rust, java, c, cpp, ruby, php, swift, kotlin, diff, dockerfile, xml, toml, graphql, jsx]
    })
  ],
  class: '*:first:mt-0 *:last:mb-0'
})
