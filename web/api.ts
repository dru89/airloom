import type { ErrorResponse } from '../shared/api.ts'

export class ApiError extends Error {
  code: ErrorResponse['error']
  constructor({ error, message }: ErrorResponse) {
    super(message)
    this.code = error
  }
}

/** Calls the API. Throws an ApiError whose message can be shown as it is. */
export async function call<T = void>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    method,
    signal,
    ...(body !== undefined && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  }).catch((err: unknown) => {
    if (signal?.aborted) throw err
    throw new Error('Could not reach Strandline. Check that npm start is running, then try again.')
  })
  if (response.ok) return (response.status === 204 ? undefined : await response.json()) as T
  const error = (await response.json().catch(() => null)) as ErrorResponse | null
  throw error ? new ApiError(error) : new Error(`Strandline answered ${response.status}`)
}

export function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
