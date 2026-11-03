import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'

const MAX_PINS = 500
const SESSION_ID = /^[\w.:-]{1,200}$/

function pinsPath(): string {
  const configured = String(useRuntimeConfig().pinsFile || '.data/pins.json')
  return isAbsolute(configured) ? configured : resolve(process.cwd(), configured)
}

/** Pinned chat ids. A tiny JSON file is enough for one user; no database. */
export async function readPins(): Promise<string[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(pinsPath(), 'utf8'))
    const ids = (parsed as { ids?: unknown })?.ids
    if (!Array.isArray(ids)) return []
    return ids.filter((id): id is string => typeof id === 'string' && SESSION_ID.test(id)).slice(0, MAX_PINS)
  } catch {
    // Missing or corrupt file: an empty pin list is a valid answer, not an error.
    return []
  }
}

export async function writePins(ids: string[]): Promise<string[]> {
  const clean = [...new Set(ids.filter(id => typeof id === 'string' && SESSION_ID.test(id)))].slice(0, MAX_PINS)
  const file = pinsPath()
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  await writeFile(temp, `${JSON.stringify({ ids: clean }, null, 2)}\n`, 'utf8')
  // Rename is atomic: a crash mid-write cannot leave a half-written pin list.
  await rename(temp, file)
  return clean
}
