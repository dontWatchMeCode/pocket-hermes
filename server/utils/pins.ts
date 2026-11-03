import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import { MAX_PINS, SESSION_ID } from './session-id.ts'

function pinsPath(): string {
  const configured = String(useRuntimeConfig().pinsFile || '.data/pins.json')
  return isAbsolute(configured) ? configured : resolve(process.cwd(), configured)
}

function valid(id: unknown): id is string {
  return typeof id === 'string' && SESSION_ID.test(id)
}

// One writer at a time: a read-modify-write over a tiny file must not interleave.
let queue: Promise<unknown> = Promise.resolve()

function serialise<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task)
  queue = run.catch(() => undefined)
  return run
}

/** Pinned chat ids. A tiny JSON file is enough for one user; no database. */
export async function readPins(): Promise<string[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(pinsPath(), 'utf8'))
    const ids = (parsed as { ids?: unknown })?.ids
    if (!Array.isArray(ids)) return []
    return ids.filter(valid).slice(0, MAX_PINS)
  } catch (error) {
    // Missing file is an empty list; a corrupt one is moved aside, so the next write cannot
    // silently erase the pins it could not read.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.error('[pins] unreadable pin file:', (error as Error).message)
      await rename(pinsPath(), `${pinsPath()}.corrupt`).catch(() => undefined)
    }
    return []
  }
}

async function writePins(ids: string[]): Promise<string[]> {
  const clean = [...new Set(ids.filter(valid))].slice(0, MAX_PINS)
  const file = pinsPath()
  await mkdir(dirname(file), { recursive: true })
  // Unique temp per write: two concurrent saves cannot rename the same path.
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`
  await writeFile(temp, `${JSON.stringify({ ids: clean }, null, 2)}\n`, 'utf8')
  await rename(temp, file)
  return clean
}

/** Toggle one pin against the stored list, so a stale browser cannot drop another's pins. */
export async function setPin(id: string, pinned: boolean): Promise<string[]> {
  if (!valid(id)) throw new Error('Invalid session id')
  return serialise(async () => {
    const current = await readPins()
    const without = current.filter(entry => entry !== id)
    const next = pinned ? [id, ...without] : without
    return writePins(next)
  })
}
