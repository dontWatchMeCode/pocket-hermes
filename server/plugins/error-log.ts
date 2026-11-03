import { logError } from '../utils/logger'

export default defineNitroPlugin((nitro) => {
  nitro.hooks.hook('error', (error, context) => {
    const event = context.event
    void logError({
      level: 'error',
      source: 'server',
      status: (error as { statusCode?: number }).statusCode,
      message: error.message,
      stack: error.stack?.split('\n').slice(0, 8).join('\n'),
      path: event?.path,
      method: event?.method
    })
  })
})
