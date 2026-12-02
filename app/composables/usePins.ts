const pinned = () => useState<string[]>('pinnedChats', () => [])
const loaded = () => useState('pinsLoaded', () => false)
let loading: Promise<void> | undefined

async function load() {
  loading ??= $fetch<{ ids: string[] }>('/api/pins', { timeout: 5000 })
    .then((result) => {
      pinned().value = result.ids
    })
    .catch(() => undefined)
    .finally(() => {
      loading = undefined
      loaded().value = true
    })
  return loading
}

/**
 * Pinned chats live on the server (`NUXT_PINS_FILE`, default `.data/pins.json`) so the phone and
 * the desktop see the same list. `useState` keeps every sidebar instance on one value.
 */
export function usePins() {
  const ids = pinned()
  const toast = useToast()

  onMounted(() => {
    void load()
  })

  async function toggle(id: string) {
    const previous = ids.value
    const pinnedNow = !previous.includes(id)
    // Optimistic, but never blank the list: a failed write restores what the user saw.
    ids.value = pinnedNow ? [id, ...previous] : previous.filter(item => item !== id)
    try {
      const saved = await $fetch<{ ids: string[] }>('/api/pins', { method: 'POST', body: { id, pinned: pinnedNow } })
      ids.value = saved.ids
    } catch {
      ids.value = previous
      toast.add({ title: pinnedNow ? 'Could not pin chat' : 'Could not unpin chat', color: 'error', icon: 'i-lucide-pin-off' })
    }
  }

  return { pinned: ids, loaded: loaded(), toggle }
}
