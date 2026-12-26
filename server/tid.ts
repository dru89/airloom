import { randomInt } from 'node:crypto'
import { isTidString } from '@atproto/lex'

const ALPHABET = '234567abcdefghijklmnopqrstuvwxyz'
const CLOCK_ID = BigInt(randomInt(1024))
let lastMicros = 0n

/** A new record key: base32 of microseconds since 1970, then 10 bits of clock id. */
export function newTid(): string {
  const micros = BigInt(Date.now()) * 1000n
  lastMicros = micros > lastMicros ? micros : lastMicros + 1n
  let value = (lastMicros << 10n) | CLOCK_ID
  let tid = ''
  for (let i = 0; i < 13; i++) {
    tid = ALPHABET[Number(value % 32n)] + tid
    value /= 32n
  }
  return tid
}

/** The time in a record key, or null if the key is not a TID. */
export function tidToMs(tid: string): number | null {
  if (!isTidString(tid)) return null
  let value = 0n
  for (const char of tid) value = value * 32n + BigInt(ALPHABET.indexOf(char))
  return Number((value >> 10n) / 1000n)
}
