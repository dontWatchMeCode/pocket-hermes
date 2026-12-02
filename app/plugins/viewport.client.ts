// iOS Safari ignores `interactive-widget` and never shrinks `dvh` for the keyboard: it pans
// the whole page up instead, sliding the header away. Size the app to the visible viewport
// and pin the page at the top so the composer sits right above the keyboard everywhere.
export default defineNuxtPlugin(() => {
  const viewport = window.visualViewport
  if (!viewport) return
  const root = document.documentElement
  let frame = 0

  function fit() {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      // Pinch zoom also shrinks the visual viewport; that is not a keyboard.
      if (Math.abs(viewport!.scale - 1) > 0.01) return
      root.style.setProperty('--app-height', `${viewport!.height}px`)
      if (window.scrollY) window.scrollTo(0, 0)
    })
  }

  viewport.addEventListener('resize', fit)
  viewport.addEventListener('scroll', fit)
  fit()
})
