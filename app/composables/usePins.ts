const pinned = () => useState<string[]>('pinnedChats', () => [])
const loaded = () => useState('pinsLoaded', () => false)
// One write at a time: each response is the whole list, so overlapping writes (and their
// rollbacks) could land out of order and undo a newer choice.
const saving = () => useState('pinsSaving', () => false)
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
  const busy = saving()
  const toast = useToast()

  onMounted(() => {
    void load()
  })

  async function toggle(id: string) {
    if (busy.value) return
    busy.value = true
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
    } finally {
      busy.value = false
    }
  }

  return { pinned: ids, loaded: loaded(), saving: busy, toggle }
}
