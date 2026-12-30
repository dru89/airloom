import { NOTIFY_URL } from './config.ts'
import { standardGuardedFetch } from './guarded-fetch.ts'

/** Sends whoever runs the server a message through ntfy, if they asked for that. Others could read it, so it names nobody. */
export async function notify(message: string): Promise<void> {
  if (!NOTIFY_URL) return
  try {
    const { ok, status } = await standardGuardedFetch(NOTIFY_URL, { method: 'POST', body: message, headers: { title: 'Strandline' } })
    if (!ok) throw new Error(`answered ${status}`)
  } catch (err) {
    console.warn(`Could not send a notification: ${err instanceof Error ? err.message : String(err)}`)
  }
}
