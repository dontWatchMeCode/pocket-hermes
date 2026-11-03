// Copy the MIT-licensed Desktop transport unchanged from an explicitly pinned checkout.
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'

const revision = '40618183853d47d96d65331bf86241b518837017'
const checkout = process.argv[2]
if (!checkout) throw new Error('Usage: node scripts/vendor-hermes.mjs /path/to/hermes-agent')
const destination = new URL('../third_party/hermes/', import.meta.url)
await mkdir(destination, { recursive: true })
for (const name of ['json-rpc-channel.ts', 'json-rpc-gateway.ts', 'gateway-events.ts', 'gateway-contract.generated.ts', 'reconnect-backoff.ts']) {
  const source = execFileSync('git', ['show', `${revision}:apps/shared/src/${name}`], { cwd: checkout })
  await writeFile(new URL(name, destination), source)
}
await writeFile(new URL('LICENSE', destination), execFileSync('git', ['show', `${revision}:LICENSE`], { cwd: checkout }))
