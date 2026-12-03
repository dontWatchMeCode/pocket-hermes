import type { Ref } from 'vue'
import { draftFromStore, draftKey, draftWrite, staleDraftKeys } from '~~/shared/draft'

/** Typing pause before a draft reaches `localStorage`. */
export const DRAFT_SAVE_DELAY = 400

/**
 * Keeps one composer's text in `localStorage`: restored on mount, written a pause after
 * typing stops, removed as soon as the field empties, and flushed when the page is hidden
 * or the chat is left — the two moments a browser can drop the in-memory value for good.
 */
export function useDraft(id: string, text: Ref<string>) {
  const key = draftKey(id)
  let timer: ReturnType<typeof setTimeout> | undefined
  // Nothing is written before the restore, or the SSR value would erase the saved draft.
  let started = false
  // Set by `forget`: a page that handed its text over must not write it back on the way out,
  // which happens after the navigation, i.e. after the unmount flush.
  let dropped = false

  function storage(): Storage | null {
    try {
      return window.localStorage
    } catch {
      // Disabled storage (private mode, blocked cookies) is not an error for the composer.
      return null
    }
  }

  function write() {
    if (timer) clearTimeout(timer)
    timer = undefined
    if (dropped) return
    const store = storage()
    if (!store) return
    try {
      // A prompt over the cap is not worth half a restore; the last saved draft stays.
      const plan = draftWrite(text.value)
      if (plan.action === 'remove') store.removeItem(key)
      else if (plan.action === 'store') store.setItem(key, plan.value)
    } catch {
      // A full quota must not break typing or sending.
    }
  }

  function schedule() {
    const plan = draftWrite(text.value)
    // Emptying is written at once: a send navigates away inside the debounce window.
    if (plan.action === 'remove') {
      write()
      return
    }
    if (timer) clearTimeout(timer)
    timer = plan.action === 'store' ? setTimeout(write, DRAFT_SAVE_DELAY) : undefined
  }

  /** Drafts abandoned on other chats are dead weight long before this page loads. */
  function prune(store: Storage) {
    const entries: { key: string, value: string | null }[] = []
    for (let index = 0; index < store.length; index++) {
      const name = store.key(index)
      if (name) entries.push({ key: name, value: store.getItem(name) })
    }
    for (const name of staleDraftKeys(entries, Date.now())) store.removeItem(name)
  }

  /** The text is sent or handed to another page: drop the stored copy until typing resumes. */
  function forget() {
    dropped = true
    if (timer) clearTimeout(timer)
    timer = undefined
    try {
      storage()?.removeItem(key)
    } catch {
      // Nothing to clean up if the store is unavailable.
    }
  }

  function onVisibility() {
    if (document.visibilityState === 'hidden') write()
  }

  onMounted(() => {
    let raw: string | null = null
    try {
      const store = storage()
      raw = store?.getItem(key) ?? null
      if (store) prune(store)
    } catch {
      // Unreadable storage means no draft, not a broken composer.
    }
    started = true
    // Something already wrote into the field (a handoff from the start page): it wins.
    if (!text.value) text.value = draftFromStore(raw)
    window.addEventListener('pagehide', write)
    document.addEventListener('visibilitychange', onVisibility)
  })

  watch(text, () => {
    dropped = false
    if (started) schedule()
  })

  onBeforeUnmount(() => {
    window.removeEventListener('pagehide', write)
    document.removeEventListener('visibilitychange', onVisibility)
    write()
  })

  return { forget }
}
