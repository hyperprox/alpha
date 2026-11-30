'use client'

// The notice a page shows above its last good reading when a background read fails: what went wrong, how old the numbers on screen are, and a Retry button.

import { GhostButton, Notice } from '@/components/vault/ui'
import { readAge } from './keep-last'

export function ReadFailed({ error, hasReading, readAt, every, held, busy, onRetry }: {
  error?: string; hasReading: boolean; readAt?: string | number | Date | null; every: string; held?: boolean; busy?: boolean; onRetry: () => void
}) {
  const t = readAt ? new Date(readAt).getTime() : NaN
  return (
    <Notice kind={hasReading ? 'warn' : 'error'}>
      <span>
        {error}{hasReading ? ` Showing the last good reading${Number.isFinite(t) ? `, read ${readAge(Date.now() - t)}` : ''}.` : ''}
        {held ? '' : ` The page tries again every ${every}.`}{' '}
        <GhostButton onClick={onRetry} disabled={busy} style={{ height: 30, padding: '0 10px' }}>{busy ? 'Reading…' : 'Retry now'}</GhostButton>
      </span>
    </Notice>
  )
}
