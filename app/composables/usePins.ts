const pinned = () => useState<string[]>('pinnedChats', () => [])
let loading: Promise<void> | undefined
let loaded = false

async function load() {
  if (loaded) return
  loading ??= $fetch<{ ids: string[] }>('/api/pins')
    .then((result) => {
      pinned().value = result.ids
      loaded = true
    })
    .catch(() => undefined)
    .finally(() => { loading = undefined })
  return loading
}

/**
 * Pinned chats live on the server (`NUXT_PINS_FILE`, default `.data/pins.json`) so the phone and
 * the desktop see the same list. `useState` keeps every sidebar instance on one value.
 */
export function usePins() {
  const ids = pinned()

  onMounted(() => {
    void load()
  })

  async function toggle(id: string) {
    const next = ids.value.includes(id)
      ? ids.value.filter(item => item !== id)
      : [id, ...ids.value]
    ids.value = next
    try {
      const saved = await $fetch<{ ids: string[] }>('/api/pins', { method: 'PUT', body: { ids: next } })
      ids.value = saved.ids
    } catch {
      // Re-read instead of guessing: the optimistic order is not authoritative.
      ids.value = []
      loaded = false
      await load()
    }
  }

  return { pinned: ids, toggle, refresh: load }
}
