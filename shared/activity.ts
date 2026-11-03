import type { LiveSessionStatus } from '../third_party/hermes/gateway-contract.generated.ts'

/** Local overrides (this tab's attached session) win over the polled table. */
export function mergeActivity(
  polled: Record<string, LiveSessionStatus>,
  local: Record<string, LiveSessionStatus>
): Record<string, LiveSessionStatus> {
  return { ...polled, ...local }
}

/** `null` removes the override so the poll can speak for that session again. */
export function withActivity(
  current: Record<string, LiveSessionStatus>,
  id: string,
  status: LiveSessionStatus | null
): Record<string, LiveSessionStatus> {
  if (status === null) {
    if (!(id in current)) return current
    return Object.fromEntries(Object.entries(current).filter(([key]) => key !== id))
  }
  if (current[id] === status) return current
  return { ...current, [id]: status }
}
