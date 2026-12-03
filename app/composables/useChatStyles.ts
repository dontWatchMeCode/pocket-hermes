import { CHAT_COLORS, DEFAULT_CHAT_STYLE, type ChatStyle } from '~~/shared/chat-style'

type Styles = Record<string, ChatStyle>

const shown = () => useState<Styles>('chatStyles', () => ({}))

// Same scheme as pins: the server's last answer with the unanswered picks replayed on top,
// and one write in flight at a time so answers cannot land out of order.
let confirmed: Styles = {}
const pending: Array<{ id: string, style: ChatStyle | null }> = []
let writes: Promise<void> = Promise.resolve()
let loading: Promise<void> | undefined

function rebuild() {
  const next = new Map(Object.entries(confirmed))
  for (const { id, style } of pending) {
    if (style) next.set(id, style)
    else next.delete(id)
  }
  shown().value = Object.fromEntries(next)
}

function load() {
  loading ??= $fetch<{ styles: Styles }>('/api/chat-styles', { timeout: 5000 })
    .then((result) => {
      confirmed = result.styles
      rebuild()
    })
    .catch(() => undefined)
    .finally(() => {
      loading = undefined
    })
  return loading
}

/** Per-chat sidebar icon and color, stored on the server (`NUXT_CHAT_STYLES_FILE`). */
export function useChatStyles() {
  const styles = shown()
  const toast = useToast()

  onMounted(() => {
    void load()
  })

  function styleOf(id: string) {
    const style = Object.hasOwn(styles.value, id) ? styles.value[id]! : DEFAULT_CHAT_STYLE
    return { ...style, classes: CHAT_COLORS[style.color] }
  }

  function setStyle(id: string, style: ChatStyle | null) {
    const change = { id, style }
    pending.push(change)
    rebuild()
    writes = writes.then(async () => {
      try {
        const saved = await $fetch<{ styles: Styles }>('/api/chat-styles', { method: 'POST', body: change })
        confirmed = saved.styles
      } catch {
        toast.add({ title: 'Could not save the chat style', color: 'error', icon: 'i-lucide-palette' })
      } finally {
        pending.splice(pending.indexOf(change), 1)
        rebuild()
      }
    })
    return writes
  }

  return { styles, styleOf, setStyle }
}
