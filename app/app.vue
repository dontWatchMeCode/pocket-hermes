<script setup lang="ts">
useHead({
  meta: [
    { charset: 'utf-8' },
    { name: 'apple-mobile-web-app-title', content: 'Pocket Hermes' },
    // Chrome on Android resizes the layout for the keyboard with this; iOS ignores it and is
    // handled by plugins/viewport.client.ts.
    { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content' },
    // Same value as `--ui-bg` and the manifest, so status bar, splash and app meet without a seam.
    { key: 'theme-color', name: 'theme-color', content: '#111111' }
  ],
  link: [
    // The .ico is for browsers without SVG favicons; `sizes="any"` keeps them off the SVG.
    { rel: 'icon', href: '/favicon.ico', sizes: 'any' },
    { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
    { rel: 'manifest', href: '/manifest.webmanifest' },
    // Opaque and full-bleed: iOS rounds the corners itself.
    { rel: 'apple-touch-icon', href: '/icon-touch-180.png' }
  ],
  htmlAttrs: { lang: 'en' }
})

useSeoMeta({
  title: 'Pocket Hermes',
  description: 'Personal Hermes client',
  robots: 'noindex, nofollow'
})

// Production only: a dev-time worker caches Vite modules and serves stale code.
onMounted(() => {
  if (import.meta.dev || !('serviceWorker' in navigator)) return
  void navigator.serviceWorker.register('/sw.js')
})
</script>

<template>
  <UApp :toaster="{ position: 'top-right' }" :tooltip="{ delayDuration: 200 }">
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
  </UApp>
</template>
