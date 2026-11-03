import { JsonRpcGatewayClient } from '~~/third_party/hermes/json-rpc-gateway'

export { JsonRpcGatewayClient }

export async function openGateway(client: JsonRpcGatewayClient) {
  const url = new URL('/api/gateway', window.location.href)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  let remove = () => {}
  let timer: ReturnType<typeof setTimeout>
  const greeting = new Promise<void>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Gateway did not become ready')), 30_000)
    remove = client.on('gateway.ready', () => resolve())
  })
  // Install the greeting waiter before connect; authentication happens inside the proxy.
  try {
    await Promise.all([client.connect(url.href), greeting])
  } finally {
    clearTimeout(timer!)
    remove()
  }
}
