export type PinChange = { id: string, pin: boolean } | { order: string[] }

/**
 * Pins in the given order. Ids the order does not name keep their place after it, so a
 * browser that has not seen a newer pin cannot drop it; ids that are not pinned are ignored.
 */
export function reorderPins(current: readonly string[], order: readonly string[]): string[] {
  const pinned = new Set(current)
  const first = [...new Set(order)].filter(id => pinned.has(id))
  const named = new Set(first)
  return [...first, ...current.filter(id => !named.has(id))]
}

/** The list as shown: the server's last confirmed list with the unanswered changes on top. */
export function replayPins(confirmed: readonly string[], pending: readonly PinChange[]) {
  return pending.reduce<string[]>((list, change) => {
    if ('order' in change) return reorderPins(list, change.order)
    const rest = list.filter(item => item !== change.id)
    return change.pin ? [change.id, ...rest] : rest
  }, [...confirmed])
}

/** One step up or down for keyboard reordering; the list is unchanged at either end. */
export function movePin(list: readonly string[], id: string, step: -1 | 1): string[] {
  const from = list.indexOf(id)
  const to = from + step
  if (from < 0 || to < 0 || to >= list.length) return [...list]
  const next = [...list]
  next.splice(from, 1)
  next.splice(to, 0, id)
  return next
}
