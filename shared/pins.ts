export type PinChange = { id: string, pin: boolean } | { order: string[] }

/**
 * A sidebar row for pin purposes: an auto-compressed chat keeps one row whose id is the live
 * tip, `root` is the chain's first id and `lineage` every id in between. A gateway that does not
 * report lineage leaves both absent, so the row is just its own id.
 */
export interface PinRowIdentity {
  id: string
  root?: string
  lineage?: readonly string[]
}

/** Pins key by the lineage root, so a compression never drops the pin. */
export function pinKey(row: PinRowIdentity): string {
  return row.root ?? row.id
}

/**
 * The row a stored id names: its own id, its lineage root, or any id inside its lineage. Pins
 * key by the root, so a row that reports only `root` must resolve too.
 */
export function pinTarget<T extends PinRowIdentity>(pin: string, rows: readonly T[]): T | undefined {
  for (const row of rows) {
    if (row.id === pin || row.root === pin) return row
  }
  for (const row of rows) {
    if (row.lineage?.includes(pin)) return row
  }
  return undefined
}

/**
 * The row a route id names, for the sidebar highlight and the chat title: a compressed chat is
 * linked by its live tip as well as by any older id of the chain.
 */
export function findSessionRow<T extends PinRowIdentity>(id: string | undefined, rows: readonly T[]): T | undefined {
  return id ? pinTarget(id, rows) : undefined
}

/**
 * The stored pins resolved onto the rendered rows, in stored order and each row once: a legacy
 * pin on an id that now sits inside a lineage lands on that row, and two ids of one chain are
 * one row. `pin` is the stored id the reorder must name.
 */
export function pinnedEntries<T extends PinRowIdentity>(pins: readonly string[], rows: readonly T[]): Array<{ pin: string, row: T }> {
  const seen = new Set<string>()
  const out: Array<{ pin: string, row: T }> = []
  for (const pin of pins) {
    const row = pinTarget(pin, rows)
    if (!row) continue
    const key = pinKey(row)
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ pin, row })
  }
  return out
}

/** Every stored id that shows `row` as pinned (a legacy pin plus a root-keyed one). */
export function pinIdsFor(row: PinRowIdentity, pins: readonly string[]): string[] {
  const ids = row.lineage ?? []
  return pins.filter(pin => pin === row.id || pin === row.root || ids.includes(pin))
}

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
