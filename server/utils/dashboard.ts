import type { DashboardSession } from './gateway-auth'
import { dashboardSession } from './gateway-auth'

let session: DashboardSession | undefined

/** One cookie jar for the socket ticket and the file staging routes. */
export function dashboard(): DashboardSession {
  session ??= dashboardSession({
    baseUrl: String(useRuntimeConfig().hermesDashboardUrl),
    username: process.env.HERMES_DASHBOARD_BASIC_AUTH_USERNAME ?? '',
    password: process.env.HERMES_DASHBOARD_BASIC_AUTH_PASSWORD ?? ''
  })
  return session
}
