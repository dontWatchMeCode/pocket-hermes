import type { JsonRpcGatewayClient } from '~~/third_party/hermes/json-rpc-gateway'

export async function openGateway(client: JsonRpcGatewayClient, closeReason: () => string) {
  const url = new URL('/api/gateway', window.location.href)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  let remove = () => {}
  let unwatch = () => {}
  let timer: ReturnType<typeof setTimeout>
  const greeting = new Promise<void>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Gateway did not become ready')), 30_000)
    remove = client.on('gateway.ready', () => resolve())
    // A socket that opens and then closes (a proxy answering 1013) never greets: fail now so
    // the reconnect ladder moves on instead of waiting out the timeout. `onState` replays the
    // current state first; only what follows the dial counts.
    let dialing = false
    unwatch = client.onState((state) => {
      if (dialing && (state === 'closed' || state === 'error')) reject(new Error(closeReason() || 'Gateway closed before it was ready'))
    })
    dialing = true
  })
  // Install the greeting waiter before connect; authentication happens inside the proxy.
  try {
    await Promise.all([client.connect(url.href), greeting])
  } catch (error) {
    // A timed-out greeting leaves a healthy-looking socket whose one-shot greeting is gone;
    // without dropping it every later attach would wait out the same timeout again.
    client.invalidate('Gateway handshake incomplete')
    throw error
  } finally {
    clearTimeout(timer!)
    remove()
    unwatch()
  }
}
