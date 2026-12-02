export type PinChange = { id: string, pin: boolean }

/** The list as shown: the server's last confirmed list with the unanswered clicks on top. */
export function replayPins(confirmed: readonly string[], pending: readonly PinChange[]) {
  return pending.reduce<string[]>((list, { id, pin }) => {
    const rest = list.filter(item => item !== id)
    return pin ? [id, ...rest] : rest
  }, [...confirmed])
}
