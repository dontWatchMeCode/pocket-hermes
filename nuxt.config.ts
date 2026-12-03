import { CHAT_ICONS } from './shared/chat-style'

// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  modules: [
    '@nuxt/eslint',
    '@nuxt/ui',
    '@comark/nuxt'
  ],

  devtools: {
    enabled: true
  },

  app: {
    head: {
      meta: [
        { name: 'mobile-web-app-capable', content: 'yes' },
        { name: 'apple-mobile-web-app-capable', content: 'yes' },
        { name: 'apple-mobile-web-app-status-bar-style', content: 'black-translucent' }
      ]
    }
  },

  css: ['~/assets/css/main.css'],

  colorMode: {
    preference: 'dark',
    fallback: 'dark'
  },

  // Server-side only: the gateway key must never reach the client bundle.
  runtimeConfig: {
    hermesDashboardUrl: 'http://127.0.0.1:9119',
    hermesBaseUrl: 'http://127.0.0.1:8642',
    hermesApiServerKey: '',
    // Comma-separated Host allowlist. Empty = loopback only (not access control).
    allowedHosts: '',
    logFile: '.data/logs/app.log',
    pinsFile: '.data/pins.json',
    chatStylesFile: '.data/chat-styles.json',
    // Design/read-only mode: no sends, no stops, no answers, no pin or chat style writes.
    readonly: false
  },

  routeRules: {
    '/**': {
      headers: {
        'content-security-policy': 'default-src \'self\'; frame-ancestors \'none\'; frame-src \'none\'; object-src \'none\'; img-src \'self\' data: blob:; style-src \'self\' \'unsafe-inline\'; script-src \'self\' \'unsafe-inline\'; connect-src \'self\'',
        'x-frame-options': 'DENY',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer'
      }
    }
  },

  compatibilityDate: '2026-06-30',

  nitro: {
    experimental: { websocket: true }
  },

  vite: {
    // Pre-bundle what the chat renderer imports on first paint. Without this Vite
    // discovers them mid-session and hard-reloads the page, which aborts an in-flight
    // gateway connection.
    optimizeDeps: {
      include: [
        'ai',
        '@vueuse/integrations/useSortable',
        'sortablejs',
        '@shikijs/langs/c',
        '@shikijs/langs/cpp',
        '@shikijs/langs/css',
        '@shikijs/langs/diff',
        '@shikijs/langs/dockerfile',
        '@shikijs/langs/go',
        '@shikijs/langs/graphql',
        '@shikijs/langs/html',
        '@shikijs/langs/java',
        '@shikijs/langs/kotlin',
        '@shikijs/langs/php',
        '@shikijs/langs/python',
        '@shikijs/langs/ruby',
        '@shikijs/langs/rust',
        '@shikijs/langs/sql',
        '@shikijs/langs/swift',
        '@shikijs/langs/toml',
        '@shikijs/langs/xml'
      ]
    }
  },

  eslint: {
    config: {
      stylistic: {
        commaDangle: 'never',
        braceStyle: '1tbs'
      }
    }
  },

  icon: {
    // Error placeholders must render even when an icon request cannot load; chat icons are
    // picked at runtime, so the scan cannot see them.
    clientBundle: {
      icons: ['lucide:image-off', ...CHAT_ICONS.map(name => name.replace(/^i-lucide-/, 'lucide:'))]
    }
  }
})
