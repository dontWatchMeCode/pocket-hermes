import type { LiveSessionStatus, SubagentSnapshot } from '../third_party/hermes/gateway-contract.generated.ts'

export function isSessionWorking(status: LiveSessionStatus | undefined) {
  return status !== undefined && status !== 'idle'
}

/** Statuses in which the agent is producing a reply; `waiting` (a question for the user) and
 * `starting`/`resuming` (no output yet) are not, so their end is not a new reply. */
const REPLYING: ReadonlySet<LiveSessionStatus> = new Set(['working', 'streaming'])

export function isSessionReplying(status: LiveSessionStatus | undefined) {
  return status !== undefined && REPLYING.has(status)
}

/** Sessions whose reply finished between two polls; a session leaving the list is not a finish. */
export function finishedSessions(previous: Record<string, LiveSessionStatus>, next: Record<string, LiveSessionStatus>) {
  return Object.keys(previous).filter(id => isSessionReplying(previous[id]) && next[id] === 'idle')
}

export function runningDelegateCount(children: readonly SubagentSnapshot[]) {
  return new Set(children.filter(child => child.status === 'running').map(child => child.subagent_id)).size
}

export function delegateRunningLabel(count: number) {
  return `${count} ${count === 1 ? 'delegate' : 'delegates'} running`
}
