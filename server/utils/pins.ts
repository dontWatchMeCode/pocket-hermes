import { reorderPins } from '../../shared/pins.ts'
import { jsonFile } from './json-file.ts'
import { MAX_PINS, SESSION_ID } from './session-id.ts'

function valid(id: unknown): id is string {
  return typeof id === 'string' && SESSION_ID.test(id)
}

const clean = (ids: unknown[]) => [...new Set(ids.filter(valid))].slice(0, MAX_PINS)

const store = jsonFile<{ ids: string[] }>({
  path: () => String(useRuntimeConfig().pinsFile || '.data/pins.json'),
  label: 'pins',
  parse: (value) => {
    const ids = (value as { ids?: unknown })?.ids
    return { ids: Array.isArray(ids) ? clean(ids) : [] }
  },
  empty: () => ({ ids: [] })
})

/** Pinned chat ids. */
export async function readPins(): Promise<string[]> {
  return (await store.read()).ids
}

/** Toggle one pin against the stored list, so a stale browser cannot drop another's pins. */
export async function setPin(id: string, pinned: boolean): Promise<string[]> {
  if (!valid(id)) throw new Error('Invalid session id')
  const saved = await store.update(({ ids }) => {
    const without = ids.filter(entry => entry !== id)
    return { ids: clean(pinned ? [id, ...without] : without) }
  })
  return saved.ids
}

/** Reorder against the stored list: pins the browser did not know about keep their place. */
export async function orderPins(order: string[]): Promise<string[]> {
  const saved = await store.update(({ ids }) => ({ ids: reorderPins(ids, order.filter(valid)) }))
  return saved.ids
}
