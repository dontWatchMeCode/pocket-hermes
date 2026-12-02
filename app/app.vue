<script setup lang="ts">
useHead({
  meta: [
    { charset: 'utf-8' },
    // Android resizes the layout for the keyboard (iOS does by default), so `h-dvh` keeps
    // the composer above it instead of scrolling the header away.
    { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content' },
    // Same value as `--ui-bg` and the manifest, so status bar, splash and app meet without a seam.
    { key: 'theme-color', name: 'theme-color', content: '#111111' }
  ],
  link: [
    { rel: 'icon', href: '/favicon.ico' },
    { rel: 'manifest', href: '/manifest.webmanifest' },
    { rel: 'apple-touch-icon', href: '/icon-192.png' }
  ],
  htmlAttrs: { lang: 'en' }
})

useSeoMeta({
  title: 'Hermes',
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
