<!-- Busy indicator: three dots stepping right. The caller sizes the square box (match the icon
     it stands in for); the row spans its width. Reduced motion leaves three still dots. -->
<template>
  <span class="grid shrink-0 place-items-center" aria-hidden="true">
    <span class="relative aspect-23/5 w-full">
      <span class="absolute left-0 aspect-square h-full rounded-full bg-current motion-safe:animate-ellipsis-in" />
      <span class="absolute left-0 aspect-square h-full rounded-full bg-current motion-safe:animate-ellipsis-step" />
      <span class="absolute left-[39.13%] aspect-square h-full rounded-full bg-current motion-safe:animate-ellipsis-step" />
      <span class="absolute left-[78.26%] aspect-square h-full rounded-full bg-current motion-safe:animate-ellipsis-out" />
    </span>
  </span>
</template>
