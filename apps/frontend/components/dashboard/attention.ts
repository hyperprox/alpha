// What needs attention on the dashboard, built once: the headline counts exactly what the "What's happening"
// list shows. No imports of components (the tests load this file directly).
import { isDeliberatelyStopped, cephHealthWord } from './summaries'

export type AttnTone = 'ok' | 'warn' | 'bad' | 'off'
export interface AttnItem {
  key: string; title: string; detail?: string; meta?: string; tone: AttnTone
  /** Where to deal with it: every problem on the list links to the page that fixes it. */
  href?: string; hrefLabel?: string
  /** A Ceph warning the person can accept (or stop accepting, when `accepted`). */
  warningCode?: string; accepted?: boolean
}

export interface AttnInput {
  nodes: Array<{ node: string; status: string }>
  quorate: boolean | null
  ceph: { status?: string; checks?: Record<string, any> } | null
  /** Used share of Proxmox-managed storage, 0-100; null when none is reported. */
  storagePct: number | null
  /** The single fullest storage; when given, the 85% rule tests it instead of the sum. */
  fullestStorage?: { name: string; pct: number } | null
  ha: unknown
  /** Services that answered "unreachable" (not "not configured"). */
  unreachable: Array<{ key: string; name: string; message?: string }>
  /** Warnings the owner accepted, by code (GET /api/accepted-warnings). */
  accepted?: Record<string, { by: string; at?: string }> | null
  alerts: Array<{ name: string; severity: string; state: string; node?: string; summary?: string; description?: string; firedAt?: string }> | null
}

export function buildAttention(i: AttnInput): AttnItem[] {
  const out: AttnItem[] = []
  for (const n of i.nodes) if (n.status !== 'online') out.push({ key: `node-${n.node}`, title: `${n.node} is offline`, tone: 'bad', meta: 'node', href: '/infrastructure', hrefLabel: 'Open Infrastructure' })
  if (i.quorate === false) out.push({ key: 'quorum', title: 'The cluster has no quorum', tone: 'bad', meta: 'cluster', href: '/ha', hrefLabel: 'Open High availability' })
  if (i.fullestStorage && i.fullestStorage.pct >= 85) out.push({ key: 'storage', title: `${i.fullestStorage.name} is ${i.fullestStorage.pct}% full`, tone: 'warn', meta: 'storage', href: '/storage', hrefLabel: 'Open Storage' })
  else if (!i.fullestStorage && i.storagePct !== null && i.storagePct >= 85) out.push({ key: 'storage', title: `Storage is ${i.storagePct}% full`, tone: 'warn', meta: 'storage', href: '/storage', hrefLabel: 'Open Storage' })
  // With Ceph's own checks listed below, its whole-cluster alert would count the same warning again (Monitoring
  // drops it the same way: lib/monitoring-title.ts withCephAlerts), so both pages give the same number.
  const cephChecks = Object.keys(i.ceph?.checks ?? {}).length > 0
  for (const a of i.alerts ?? []) {
    if (a.state !== 'firing') continue
    if (cephChecks && /^CephHealth(Warning|Error)$/.test(a.name)) continue
    out.push({
      key: `alert-${a.name}-${a.node ?? ''}-${a.firedAt ?? ''}`, title: a.summary || a.name, detail: a.description || undefined,
      tone: a.severity === 'critical' ? 'bad' : 'warn',
      href: a.node ? '/infrastructure' : '/monitoring', hrefLabel: a.node ? 'Open Infrastructure' : 'Open Monitoring',
      meta: [a.node, a.severity, a.firedAt && `since ${new Date(a.firedAt).toLocaleString()}`].filter(Boolean).join(' · '),
    })
  }
  if (i.ceph) {
    for (const key of Object.keys(i.ceph.checks ?? {})) {
      const c = i.ceph.checks?.[key]
      const message = typeof c?.summary?.message === 'string' && c.summary.message ? c.summary.message : ''
      const more = Array.isArray(c?.detail) ? c.detail.map((d: any) => d?.message).filter(Boolean).slice(0, 2).join(' ') : ''
      const acc = i.accepted?.[key]
      out.push({ key: `ceph-${key}`, title: message ? `Ceph: ${message}` : `Ceph: ${key}`,
        detail: acc ? `(accepted by ${acc.by})` : [message ? key : '', more].filter(Boolean).join(' · ') || undefined,
        tone: acc ? 'off' : i.ceph.status === 'HEALTH_ERR' ? 'bad' : 'warn', meta: 'storage',
        href: '/storage', hrefLabel: 'Open Storage', warningCode: key, accepted: !!acc })
    }
  }
  for (const h of Array.isArray(i.ha) ? i.ha : []) {
    if (h?.type === 'service' && h.crm_state && h.crm_state !== 'started' && !isDeliberatelyStopped(h)) {
      out.push({ key: `ha-${h.id}`, title: `${h.sid ?? h.id} is ${h.crm_state}`, tone: 'warn', meta: 'high availability', href: '/ha', hrefLabel: 'Open High availability' })
    }
  }
  for (const s of i.unreachable) out.push({ key: `svc-${s.key}`, title: `${s.name} is unreachable`, detail: s.message, tone: 'bad', meta: 'service', href: s.key === 'npm' ? '/proxy' : '/monitoring', hrefLabel: s.key === 'npm' ? 'Open Proxy' : 'Open Monitoring' })
  return out
}

/** Items that count towards "N things need attention": a problem or a warning, not an inactive note. */
export const attentionItems = (items: AttnItem[]) => items.filter(x => x.tone === 'bad' || x.tone === 'warn')

export function attentionTitle(items: AttnItem[], cephStatus?: string): string {
  const n = attentionItems(items).length
  if (n) return `${n} thing${n === 1 ? '' : 's'} need${n === 1 ? 's' : ''} attention`
  return cephStatus === 'HEALTH_WARN' ? `Running · Ceph reports a ${cephHealthWord(cephStatus)}` : 'All systems normal'
}
