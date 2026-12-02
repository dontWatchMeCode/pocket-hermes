<!-- Busy indicator. The caller sizes the box (match the icon it stands in for); the dot
     scales with it and stays still under reduced motion. -->
<template>
  <span class="grid shrink-0 place-items-center" aria-hidden="true">
    <span class="size-2/5 rounded-full bg-current motion-safe:animate-pulse-dot" />
  </span>
</template>
