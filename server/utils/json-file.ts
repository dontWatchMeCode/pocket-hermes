import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'

/**
 * A tiny JSON file as the store for one user's settings; no database. Writes are atomic
 * (temp file + rename) and run one at a time, so a read-modify-write never interleaves.
 */
export function jsonFile<T>(options: { path: () => string, label: string, parse: (value: unknown) => T, empty: () => T }) {
  const file = () => {
    const configured = options.path()
    return isAbsolute(configured) ? configured : resolve(process.cwd(), configured)
  }
  let queue: Promise<unknown> = Promise.resolve()

  async function read(): Promise<T> {
    try {
      return options.parse(JSON.parse(await readFile(file(), 'utf8')))
    } catch (error) {
      // Missing file is empty; a corrupt one is moved aside, so the next write cannot
      // silently erase what it could not read.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error(`[${options.label}] unreadable file:`, (error as Error).message)
        await rename(file(), `${file()}.corrupt`).catch(() => undefined)
      }
      return options.empty()
    }
  }

  async function write(value: T): Promise<T> {
    const path = file()
    await mkdir(dirname(path), { recursive: true })
    // Unique temp per write: two concurrent saves cannot rename the same path.
    const temp = `${path}.${process.pid}.${randomUUID()}.tmp`
    await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    await rename(temp, path)
    return value
  }

  /** Change the stored value against what is on disk now, never a client's snapshot. */
  function update(change: (current: T) => T): Promise<T> {
    const run = queue.then(async () => write(change(await read())))
    queue = run.catch(() => undefined)
    return run
  }

  return { read, update }
}
