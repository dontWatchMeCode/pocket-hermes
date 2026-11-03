type Payload = { level: 'error' | 'warn', message: string, stack?: string, context?: Record<string, unknown> }

function report(payload: Payload) {
  // Keep it fire-and-forget: a logger must never break the page.
  void $fetch('/api/log', { method: 'POST', body: payload }).catch(() => {})
}

export default defineNuxtPlugin((nuxtApp) => {
  nuxtApp.vueApp.config.errorHandler = (error, _instance, info) => {
    const err = error instanceof Error ? error : new Error(String(error))
    report({ level: 'error', message: err.message, stack: err.stack, context: { info } })
  }

  window.addEventListener('error', (event) => {
    report({
      level: 'error',
      message: event.message,
      stack: event.error?.stack,
      context: { source: event.filename, line: event.lineno }
    })
  })

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason
    report({
      level: 'error',
      message: reason instanceof Error ? reason.message : String(reason),
      stack: reason instanceof Error ? reason.stack : undefined,
      context: { source: 'unhandledrejection' }
    })
  })
})
