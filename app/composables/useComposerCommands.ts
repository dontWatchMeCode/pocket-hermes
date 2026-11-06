import type { CompletionItem } from '~~/third_party/hermes/gateway-contract.generated'
import type { ComposerTrigger } from '~~/shared/composer-triggers'
import { cleanCompletionLabel, composerTrigger, insertCompletion, replaceRange } from '~~/shared/composer-triggers'
import { onScopeDispose, watch } from 'vue'
import { gatewayRequest } from './useGatewayConnection'

export interface SuggestionRow {
  id: string
  label: string
  meta: string
  /** What the gateway asked us to insert (a ref, a command name, or an arg stub). */
  insert: string
  /** 0-based column the accepted row replaces from; 1 means the whole trigger. */
  replaceFrom: number
}

/** `/` and `@` completions, debounced and keyed to the attached session. */
export function useComposerCommands(sessionId: () => string | undefined, enabled: () => boolean) {
  const open = ref(false)
  const rows = shallowRef<SuggestionRow[]>([])
  const index = ref(0)
  const loading = ref(false)
  const trigger = shallowRef<ComposerTrigger | null>(null)
  onScopeDispose(close)
  watch(enabled, (on) => {
    if (!on) close()
  })

  let timer: ReturnType<typeof setTimeout> | undefined
  let sequence = 0
  let queued: { caret: number, text: string } | null = null

  function close() {
    // Bump the token: an RPC already in flight must not reopen what the user closed.
    sequence++
    clearTimeout(timer)
    open.value = false
    rows.value = []
    index.value = 0
    trigger.value = null
    loading.value = false
    queued = null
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
    // Same token while a request is pending: keystrokes (input + keyup) must not
    // restart the fetch or reset the highlighted row.
    if (trigger.value?.kind === next.kind && trigger.value.query === next.query
      && trigger.value.start === next.start && trigger.value.end === next.end
      && (open.value || loading.value)) return
    trigger.value = next
    rows.value = []
    index.value = 0
    open.value = false
    const wasLoading = loading.value
    loading.value = true
    clearTimeout(timer)
    // Only a change that arrived while a request was in flight needs a follow-up;
    // queueing every refresh made an empty/erroring result re-arm itself forever.
    if (wasLoading) queued = { text, caret }
    const token = ++sequence
    const latest = { text, caret }
    timer = setTimeout(() => void load(next, latest.text, token), 120)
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
        label: cleanCompletionLabel(item.display || (next.kind === 'slash' ? `/${item.text}` : item.text)),
        meta: cleanCompletionLabel(item.meta ?? ''),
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
      if (token === sequence) {
        loading.value = false
        const next = queued
        queued = null
        if (next) refresh(next.text, next.caret)
      }
    }
  }

  function move(delta: number) {
    if (!rows.value.length) return
    index.value = (index.value + delta + rows.value.length) % rows.value.length
  }

  function accept(text: string, position = index.value): { caret: number, text: string } | null {
    const row = rows.value[position]
    const current = trigger.value
    if (!row || !current) return null
    // `replace_from` is a 0-based column into the sent text (1 means "whole command").
    const trailing = row.insert.endsWith('/') ? '' : ' '
    const argument = current.kind === 'slash' && row.replaceFrom > 1
    // A column past the token means the gateway counted a separator we do not have.
    const separator = argument && row.replaceFrom > current.end ? ' ' : ''
    const stub = current.kind === 'slash' && !row.insert.startsWith('/') && !argument
      ? `/${row.insert}`
      : row.insert
    const insertion = `${separator}${stub}${trailing}`
    if (!argument) {
      const result = insertCompletion(text, current, insertion)
      close()
      return result
    }
    const start = Math.min(row.replaceFrom, current.end)
    const result = replaceRange(text, start, current.end, insertion)
    close()
    return result
  }

  return { accept, close, index, loading, move, open, refresh, rows }
}
