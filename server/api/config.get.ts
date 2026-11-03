import { isReadOnly } from '../utils/readonly'

/** The few runtime flags the client needs; nothing secret belongs here. */
export default defineEventHandler(() => ({ readonly: isReadOnly() }))
