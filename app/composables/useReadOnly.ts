/**
 * `NUXT_READONLY=true` makes the app a viewer: no prompts, no stop, no answers, no pin writes.
 * The server enforces it too (the proxy refuses mutating methods and answers), this only keeps
 * the UI honest. Loaded with the page so the first paint already knows.
 */
export function useReadOnly() {
  const { data } = useFetch<{ readonly: boolean }>('/api/config', {
    key: 'readonly',
    default: () => ({ readonly: false })
  })
  return computed(() => data.value.readonly === true)
}
