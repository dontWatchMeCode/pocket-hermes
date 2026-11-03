interface GatewayLogin {
  baseUrl: string
  username: string
  password: string
  fetch?: typeof globalThis.fetch
}

/** Desktop's password-login → session cookie → one-use WS ticket flow, server-only. */
export function gatewayAuthenticator(options: GatewayLogin) {
  const base = new URL(options.baseUrl)
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new Error('Invalid dashboard URL')
  }
  const request = options.fetch ?? globalThis.fetch
  let cookie = ''
  let login: Promise<void> | undefined
  function adoptCookies(response: Response) {
    const jar = new Map(cookie.split('; ').filter(Boolean).map((entry) => {
      const index = entry.indexOf('=')
      return [entry.slice(0, index), entry.slice(index + 1)]
    }))
    for (const header of response.headers.getSetCookie()) {
      const entry = header.split(';')[0]!
      const index = entry.indexOf('=')
      jar.set(entry.slice(0, index), entry.slice(index + 1))
    }
    cookie = [...jar].map(([key, value]) => `${key}=${value}`).join('; ')
  }
  async function signIn() {
    if (!options.username || !options.password) throw new Error('Dashboard credentials are not configured')
    const response = await request(`${base.href.replace(/\/$/, '')}/auth/password-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Origin': base.origin },
      body: JSON.stringify({ provider: 'basic', username: options.username, password: options.password }),
      signal: AbortSignal.timeout(10_000),
      redirect: 'manual'
    })
    if (!response.ok) throw new Error(`Dashboard login failed (${response.status})`)
    adoptCookies(response)
    if (!cookie) throw new Error('Dashboard login returned no session cookie')
  }
  return async function ticketUrl(): Promise<string> {
    if (!cookie) {
      login ??= signIn().finally(() => {
        login = undefined
      })
      await login
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await request(`${base.href.replace(/\/$/, '')}/api/auth/ws-ticket`, {
        method: 'POST',
        headers: { 'Cookie': cookie, 'Origin': base.origin, 'Content-Type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(10_000),
        redirect: 'manual'
      })
      if ([401, 403, 302].includes(response.status) && attempt === 0) {
        cookie = ''
        login ??= signIn().finally(() => {
          login = undefined
        })
        await login
        continue
      }
      if (!response.ok) throw new Error(`Dashboard ticket failed (${response.status})`)
      adoptCookies(response)
      const data = await response.json() as { ticket?: unknown }
      if (typeof data.ticket !== 'string' || !data.ticket) throw new Error('Dashboard returned no WebSocket ticket')
      const url = new URL(`${base.href.replace(/\/$/, '')}/api/ws`)
      url.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:'
      url.searchParams.set('ticket', data.ticket)
      return url.href
    }
    throw new Error('Dashboard authentication failed')
  }
}
