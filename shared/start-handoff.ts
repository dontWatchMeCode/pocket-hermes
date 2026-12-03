export async function handoffDraft<T>(
  pending: { value: T | null },
  draft: T,
  enter: () => Promise<boolean>,
  restore: (draft: T) => void
) {
  pending.value = draft
  const owned = pending.value
  let entered = false
  try {
    entered = await enter()
    return entered
  } finally {
    if (!entered && pending.value === owned) {
      pending.value = null
      restore(draft)
    }
  }
}
