const pinned = () => useState<string[]>('pinnedChats', () => [])
const loaded = () => useState('pinsLoaded', () => false)
// Writes go out one at a time: each response is the whole list, so overlapping writes could
// land out of order and undo a newer choice. Every click still shows at once.
let writes: Promise<void> = Promise.resolve()
let queued = 0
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

  const apply = (list: string[], id: string, pin: boolean) =>
    pin ? [id, ...list.filter(item => item !== id)] : list.filter(item => item !== id)

  function toggle(id: string) {
    const pinnedNow = !ids.value.includes(id)
    ids.value = apply(ids.value, id, pinnedNow)
    queued++
    writes = writes.then(async () => {
      try {
        const saved = await $fetch<{ ids: string[] }>('/api/pins', { method: 'POST', body: { id, pinned: pinnedNow } })
        // A later click is still queued: its optimistic state is newer than this answer.
        if (queued === 1) ids.value = saved.ids
      } catch {
        // Undo only this click, never a newer one.
        ids.value = apply(ids.value, id, !pinnedNow)
        toast.add({ title: pinnedNow ? 'Could not pin chat' : 'Could not unpin chat', color: 'error', icon: 'i-lucide-pin-off' })
      } finally {
        queued--
      }
    })
    return writes
  }

  return { pinned: ids, loaded: loaded(), toggle }
}
