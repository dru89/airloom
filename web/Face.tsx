import { useState } from 'react'
import { initialOf } from './links.ts'

const TINTS = 6

interface FaceProps {
  account: { did: string; handle: string | null; avatarUrl: string | null }
  className?: string
}

/** An account's picture, or its first letter when there is none. The name is always given nearby. */
export function Face({ account, className = '' }: FaceProps) {
  const [broken, setBroken] = useState(false)
  // The end of a DID is as good as random, so each account keeps one of the tints.
  const tint = account.did.charCodeAt(account.did.length - 1) % TINTS
  return (
    <span className={`face tint-${tint} ${className}`} aria-hidden="true">
      {account.avatarUrl && !broken ? <img src={account.avatarUrl} alt="" draggable={false} onError={() => setBroken(true)} /> : initialOf(account)}
    </span>
  )
}
