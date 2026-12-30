import ipaddr from 'ipaddr.js'

/** Counts requests from each visitor, starting again every `windowMs`. */
export class RateLimit {
  #max: number
  #windowMs: number
  #counts = new Map<string, number>()
  #endsAt = 0

  constructor(max: number, windowMs: number) {
    this.#max = max
    this.#windowMs = windowMs
  }

  /** Counts one request. Returns how many seconds to wait if it is one too many, or null. */
  take(visitor: string): number | null {
    const now = Date.now()
    if (now >= this.#endsAt) {
      this.#counts.clear()
      this.#endsAt = now + this.#windowMs
    }
    const count = (this.#counts.get(visitor) ?? 0) + 1
    this.#counts.set(visitor, count)
    return count > this.#max ? Math.ceil((this.#endsAt - now) / 1_000) : null
  }
}

/** Who an address belongs to. One IPv6 customer usually has a whole /64 to pick addresses from. */
export function visitorAt(address: string): string {
  if (!ipaddr.isValid(address)) return address
  const parsed = ipaddr.process(address)
  return parsed instanceof ipaddr.IPv6 ? parsed.parts.slice(0, 4).join(':') : parsed.toString()
}
