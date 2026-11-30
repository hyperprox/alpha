'use client'

import type { CertsPolicyStatus } from '@hyperprox/types'
import { Badge, Icon, Notice, StagingBadge, fmtDateTime } from './ui'
import { styles } from '@/components/visual/kit'

/** Hours since the last probe when it is older than a day and a bit (a daily check should never be older), else null. */
function staleHours(checkedAt: string | null | undefined): number | null {
  if (!checkedAt) return null
  const t = Date.parse(checkedAt)
  if (!Number.isFinite(t)) return null
  const h = (Date.now() - t) / 3_600_000
  return h > 26 ? h : null
}
function staleText(h: number): string {
  const d = Math.floor(h / 24)
  return d >= 2 ? `${d} days` : `${Math.floor(h)} hours`
}

export function PolicyStrip({ policy, error, checkedAt, refreshing, onCheck }: {
  policy: CertsPolicyStatus | null
  error: string | null
  checkedAt: string | null
  refreshing: boolean
  onCheck: () => void
}) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {policy ? (
            <>
              <Badge tone={policy.loaded ? 'good' : 'warn'}>{policy.loaded ? 'policy loaded' : 'policy not loaded'}</Badge>
              {policy.loaded && (
                <span className="font-mono text-xs" style={{ color: 'var(--text-muted)' }} title={policy.acme.email ? `ACME contact ${policy.acme.email}` : undefined}>
                  ACME {policy.acme.directory}
                </span>
              )}
              {policy.loaded && policy.acme.staging && <StagingBadge />}
              {policy.loaded && (
                <span className="font-mono text-xs" style={{ color: 'var(--text-muted)' }}>
                  <span title={policy.schedule.cron}>next check {fmtDateTime(policy.schedule.nextRun)}</span>
                </span>
              )}
              {checkedAt && <span className="font-mono text-xs" style={{ color: 'var(--text-dim)' }}>last probed {fmtDateTime(checkedAt)}</span>}
              {staleHours(checkedAt) !== null && (
                <Badge tone="warn">Last checked {staleText(staleHours(checkedAt)!)} ago: the counts above may be out of date. Press Check now.</Badge>
              )}
            </>
          ) : (
            <span className="text-sm" style={{ color: 'var(--text-muted)' }}>{error ? 'Policy status unavailable' : 'Reading policy...'}</span>
          )}
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button type="button" className={`${styles.btn} ${styles.btnPri}`} onClick={onCheck} disabled={refreshing}><Icon name="refresh" />{refreshing ? 'Checking...' : 'Check now'}</button>
        </div>
      </div>
      {error && <Notice tone="crit">{error}</Notice>}
      {policy?.loaded && policy.created && (
        <Notice tone="info">
          HyperProx created <span className="font-mono">{policy.path}</span> with safe defaults: discovered endpoints are checked, and
          nothing is issued or deployed until you add a certificate to it. The example inside shows every option.
        </Notice>
      )}
      {policy && !policy.loaded && (
        <Notice tone="warn">
          Monitoring works without a policy file, but nothing can be issued until <span className="font-mono">config/certs.yaml</span> exists
          and validates. HyperProx creates one with safe defaults when there is none; why this one did not load is below.
          {policy.error && <div className="mt-1 font-mono text-xs">{policy.error}</div>}
          <div className="mt-1 font-mono text-xs" style={{ opacity: 0.8 }}>{policy.path}</div>
        </Notice>
      )}
    </div>
  )
}
