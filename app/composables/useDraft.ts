import type { Ref } from 'vue'
import { draftFromStore, draftKey, draftToStore } from '~~/shared/draft'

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
      const value = draftToStore(text.value)
      if (value === null) store.removeItem(key)
      else store.setItem(key, value)
    } catch {
      // A full quota must not break typing or sending.
    }
  }

  function schedule() {
    // Emptying is written at once: a send navigates away inside the debounce window.
    if (!draftToStore(text.value)) {
      write()
      return
    }
    if (timer) clearTimeout(timer)
    timer = setTimeout(write, DRAFT_SAVE_DELAY)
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
      raw = storage()?.getItem(key) ?? null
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
