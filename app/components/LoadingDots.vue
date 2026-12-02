<!-- Busy indicator: three dots stepping right. The caller sizes the square box (match the icon
     it stands in for); the row spans its width. SVG so dots a few pixels wide stay round
     instead of snapping to the pixel grid. Reduced motion leaves three still dots. -->
<template>
  <svg
    class="shrink-0"
    viewBox="0 -9 23 23"
    fill="currentColor"
    aria-hidden="true"
  >
    <circle
      class="origin-center transform-fill motion-safe:animate-ellipsis-in"
      cx="2.5"
      cy="2.5"
      r="2.5"
    />
    <circle
      class="transform-fill motion-safe:animate-ellipsis-step"
      cx="2.5"
      cy="2.5"
      r="2.5"
    />
    <circle
      class="transform-fill motion-safe:animate-ellipsis-step"
      cx="11.5"
      cy="2.5"
      r="2.5"
    />
    <circle
      class="origin-center transform-fill motion-safe:animate-ellipsis-out"
      cx="20.5"
      cy="2.5"
      r="2.5"
    />
  </svg>
</template>
