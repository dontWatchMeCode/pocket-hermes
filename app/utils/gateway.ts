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

export async function createGatewaySession(requestId: string) {
  const client = new JsonRpcGatewayClient()
  try {
    await openGateway(client)
    const result = await client.request<{ session_id: string, stored_session_id: string }>('session.create', {
      source: 'gui', close_on_disconnect: false, idempotency_key: requestId
    })
    if (!result.stored_session_id) throw new Error('Gateway returned no stored session id')
    return result.stored_session_id
  } finally { client.close() }
}
