export default defineEventHandler(async () => ({ ids: await readPins() }))
