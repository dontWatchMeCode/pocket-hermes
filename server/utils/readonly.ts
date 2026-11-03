/** `NUXT_READONLY=true` turns the app into a viewer for design work. */
export function isReadOnly(): boolean {
  return useRuntimeConfig().readonly === true || String(useRuntimeConfig().readonly) === 'true'
}
