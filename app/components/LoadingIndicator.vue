<!-- Busy indicator: a disc swelling out and fading. The caller sizes the square box (match the
     icon it stands in for). SVG so a few pixels stay round. Reduced motion leaves a still,
     smaller dot. -->
<template>
  <svg
    class="shrink-0"
    viewBox="0 0 24 24"
    fill="currentColor"
    aria-hidden="true"
  >
    <circle
      class="origin-center transform-fill motion-safe:animate-ripple motion-reduce:scale-50"
      cx="12"
      cy="12"
      r="12"
    />
  </svg>
</template>
