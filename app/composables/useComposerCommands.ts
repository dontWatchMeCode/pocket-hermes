import type { CompletionItem } from '~~/third_party/hermes/gateway-contract.generated'
import type { ComposerTrigger } from '~~/shared/composer-triggers'
import { composerTrigger, insertCompletion } from '~~/shared/composer-triggers'
import { gatewayRequest } from './useGatewayConnection'

export interface SuggestionRow {
  id: string
  label: string
  meta: string
  /** What the gateway asked us to insert (a ref, a command name, or an arg stub). */
  insert: string
  /** 1-based column the accepted row replaces from; 1 means the whole trigger. */
  replaceFrom: number
}

/** `/` and `@` completions, debounced and keyed to the attached session. */
export function useComposerCommands(sessionId: () => string | undefined, enabled: () => boolean) {
  const open = ref(false)
  const rows = shallowRef<SuggestionRow[]>([])
  const index = ref(0)
  const loading = ref(false)
  const trigger = shallowRef<ComposerTrigger | null>(null)
  let timer: ReturnType<typeof setTimeout> | undefined
  let sequence = 0

  function close() {
    clearTimeout(timer)
    open.value = false
    rows.value = []
    index.value = 0
    trigger.value = null
    loading.value = false
  }

  function refresh(text: string, caret: number) {
    if (!enabled() || !sessionId()) {
      close()
      return
    }
    const next = composerTrigger(text, caret)
    if (!next) {
      close()
      return
    }
    trigger.value = next
    clearTimeout(timer)
    const token = ++sequence
    timer = setTimeout(() => void load(next, text, token), 120)
  }

  async function load(next: ComposerTrigger, text: string, token: number) {
    loading.value = true
    try {
      const session = sessionId()
      const result = next.kind === 'slash'
        ? await gatewayRequest<{ items?: CompletionItem[], replace_from?: number }>('complete.slash', {
            text: next.query,
            ...(session ? { session_id: session } : {})
          })
        : await gatewayRequest<{ items?: CompletionItem[] }>('complete.path', {
            word: `@${next.query}`,
            ...(session ? { session_id: session } : {})
          })
      if (token !== sequence) return
      const replaceFrom = 'replace_from' in result && typeof result.replace_from === 'number' ? result.replace_from : 1
      rows.value = (result.items ?? []).slice(0, 20).map((item, position) => ({
        id: `${item.text}|${position}`,
        label: item.display || (next.kind === 'slash' ? `/${item.text}` : item.text),
        meta: item.meta ?? '',
        insert: item.text,
        replaceFrom
      }))
      index.value = 0
      open.value = rows.value.length > 0
    } catch {
      if (token !== sequence) return
      rows.value = []
      open.value = false
    } finally {
      if (token === sequence) loading.value = false
    }
  }

  function move(delta: number) {
    if (!rows.value.length) return
    index.value = (index.value + delta + rows.value.length) % rows.value.length
  }

  function acceptAt(position: number, text: string, caret: number): { caret: number, text: string } | null {
    index.value = position
    return accept(text, caret)
  }

  function accept(text: string, caret: number): { caret: number, text: string } | null {
    const row = rows.value[index.value]
    const current = trigger.value
    if (!row || !current) return null
    let insertion: string
    if (current.kind === 'mention') {
      insertion = `${row.insert} `
    } else if (row.replaceFrom > 1) {
      // Arg completion: the row carries only the argument stub.
      insertion = `${text.slice(0, row.replaceFrom - 1)}${row.insert} `
    } else {
      insertion = `${row.insert.startsWith('/') ? row.insert : `/${row.insert}`} `
    }
    const result = insertCompletion(text, current, caret, insertion)
    close()
    return result
  }

  return { accept, acceptAt, close, index, loading, move, open, refresh, rows, trigger }
}
