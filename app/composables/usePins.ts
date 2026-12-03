import { pinIdsFor, pinKey, replayPins, type PinChange, type PinRowIdentity } from '~~/shared/pins'

const pinned = () => useState<string[]>('pinnedChats', () => [])
const loaded = () => useState('pinsLoaded', () => false)

// What the list shows is the server's last word with the clicks still in flight replayed on
// top. Writes go out one at a time (each answer is the whole list, so overlapping ones could
// land out of order); any answer — a write, a failure, a reload — rebuilds from that.
// Client only: loads start on mount and writes on click.
let confirmed: string[] = []
const pending: PinChange[] = []
let writes: Promise<void> = Promise.resolve()
let loading: Promise<void> | undefined

function rebuild() {
  pinned().value = replayPins(confirmed, pending)
}

async function load() {
  loading ??= $fetch<{ ids: string[] }>('/api/pins', { timeout: 5000 })
    .then((result) => {
      confirmed = result.ids
      rebuild()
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

  function send(change: PinChange, failure: string) {
    pending.push(change)
    rebuild()
    writes = writes.then(async () => {
      try {
        const body = 'order' in change ? { order: change.order } : { id: change.id, pinned: change.pin }
        const saved = await $fetch<{ ids: string[] }>('/api/pins', { method: 'POST', body })
        confirmed = saved.ids
      } catch {
        toast.add({ title: failure, color: 'error', icon: 'i-lucide-pin-off' })
      } finally {
        pending.splice(pending.indexOf(change), 1)
        rebuild()
      }
    })
    return writes
  }

  /**
   * Unpin a row: every stored id that shows it as pinned, so a pin saved before a compression
   * (a plain id now inside the lineage) is removed too instead of resurfacing. An unpinned row
   * pins under its lineage root, which a compression keeps.
   */
  function toggle(row: PinRowIdentity) {
    const stored = pinIdsFor(row, ids.value)
    if (stored.length === 0) return send({ id: pinKey(row), pin: true }, 'Could not pin chat')
    return stored.reduce<Promise<void>>(
      (previous, id) => previous.then(() => send({ id, pin: false }, 'Could not unpin chat')),
      Promise.resolve()
    )
  }

  /** The pinned ids in their new order, as shown. */
  function reorder(order: string[]) {
    return send({ order }, 'Could not reorder pins')
  }

  return { pinned: ids, loaded: loaded(), toggle, reorder }
}
