import { chatStyle, MAX_CHAT_STYLES, type ChatStyle } from '../../shared/chat-style.ts'
import { jsonFile } from './json-file.ts'
import { SESSION_ID } from './session-id.ts'

export type ChatStyles = Record<string, ChatStyle>

function clean(value: unknown): ChatStyles {
  const styles = new Map<string, ChatStyle>()
  if (!value || typeof value !== 'object') return {}
  for (const [id, entry] of Object.entries(value).slice(-MAX_CHAT_STYLES)) {
    const style = chatStyle(entry)
    if (style && SESSION_ID.test(id)) styles.set(id, style)
  }
  return Object.fromEntries(styles)
}

const store = jsonFile<{ styles: ChatStyles }>({
  path: () => String(useRuntimeConfig().chatStylesFile || '.data/chat-styles.json'),
  label: 'chat-styles',
  parse: value => ({ styles: clean((value as { styles?: unknown })?.styles) }),
  empty: () => ({ styles: {} })
})

/** Per-chat icon and color for the sidebar; chats without an entry use the default. */
export async function readChatStyles(): Promise<ChatStyles> {
  return (await store.read()).styles
}

/** Set one chat's style; the default (or null) removes its entry. */
export async function setChatStyle(id: string, style: ChatStyle | null): Promise<ChatStyles> {
  if (!SESSION_ID.test(id)) throw new Error('Invalid session id')
  const saved = await store.update(({ styles }) => {
    const { [id]: _previous, ...rest } = styles
    const next = chatStyle(style)
    // Newest last: the cap drops the oldest entries first.
    return { styles: clean(next ? { ...rest, [id]: next } : rest) }
  })
  return saved.styles
}
