import type { LiveSessionStatus, SubagentSnapshot } from '../third_party/hermes/gateway-contract.generated.ts'

export function isSessionWorking(status: LiveSessionStatus | undefined) {
  return status !== undefined && status !== 'idle'
}

export function finishedSessions(previous: Record<string, LiveSessionStatus>, next: Record<string, LiveSessionStatus>) {
  return Object.keys(previous).filter(id => isSessionWorking(previous[id]) && next[id] === 'idle')
}

export function runningDelegateCount(children: readonly SubagentSnapshot[]) {
  return new Set(children.filter(child => child.status === 'running').map(child => child.subagent_id)).size
}

export function delegateRunningLabel(count: number) {
  return `${count} ${count === 1 ? 'delegate' : 'delegates'} running`
}
