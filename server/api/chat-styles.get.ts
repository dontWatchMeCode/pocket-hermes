import { readChatStyles } from '../utils/chat-styles'

export default defineEventHandler(async () => ({ styles: await readChatStyles() }))
