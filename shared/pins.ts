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

/** Reorder the rendered rows without changing the slots of pins outside the sidebar window. */
export function moveVisiblePin(all: readonly string[], visible: string[], from: number, to: number): string[] | null {
  const id = visible[from]
  if (!id || from === to || to < 0 || to >= visible.length) return null
  const slots = new Set(visible)
  const reordered = [...visible]
  reordered.splice(from, 1)
  reordered.splice(to, 0, id)
  let index = 0
  return all.map(pin => slots.has(pin) ? reordered[index++]! : pin)
}
