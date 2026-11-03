const readonly = () => useState<boolean>('readonly', () => false)
let loading: Promise<void> | undefined
let loaded = false

async function load() {
  if (loaded) return
  loading ??= $fetch<{ readonly: boolean }>('/api/config')
    .then((config) => {
      readonly().value = config.readonly
      loaded = true
    })
    .catch(() => undefined)
    .finally(() => { loading = undefined })
  return loading
}

/**
 * `NUXT_READONLY=true` makes the app a viewer: no prompts, no stop, no answers, no pin writes.
 * The server enforces it too (the proxy refuses mutating methods), this only keeps the UI honest.
 */
export function useReadOnly() {
  const flag = readonly()
  onMounted(() => {
    void load()
  })
  return flag
}
