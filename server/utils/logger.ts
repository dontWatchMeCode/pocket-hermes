import { appendFile, mkdir, rename, stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

const MAX_BYTES = 2_000_000

function logFile(): string {
  return resolve(String(useRuntimeConfig().logFile || '.data/logs/app.log'))
}

/** Append one JSON line; rotate at 2 MB so a runaway client cannot fill the disk. */
export async function logError(entry: Record<string, unknown>): Promise<void> {
  const file = logFile()
  try {
    await mkdir(dirname(file), { recursive: true })
    const size = await stat(file).then(s => s.size).catch(() => 0)
    if (size > MAX_BYTES) await rename(file, `${file}.1`).catch(() => {})
    await appendFile(file, `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`)
  } catch (err) {
    console.error('[logger] could not write', file, err)
  }
}
