// =============================================================================
//  HyperProx: reading the audit trail (GET /api/audit)
//
//  The rows lib/audit.ts writes, shaped for a page: when, who, what, on what, and how it went. Rows were already
//  scrubbed when written (no values under secret-looking keys); they are scrubbed again here, so a row an older
//  version wrote cannot put one on screen. Read-only: nothing here changes a row.
// =============================================================================

import { scrubDetails } from "./audit"

export interface AuditRowIn { id: string; action: string; resource: string; details: unknown; createdAt: Date }

export interface AuditEntry {
  id:       string
  at:       string
  by:       string | null
  tokenName: string | null
  action:   string
  resource: string
  /** ok, failed or empty when the row does not say. */
  result:   "ok" | "failed" | ""
  details:  Record<string, unknown>
}

export const AUDIT_PAGE_MAX = 200

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

/** How a row went, from what it recorded about itself; empty when it recorded nothing either way. */
export function resultOf(action: string, details: Record<string, unknown>): "ok" | "failed" | "" {
  if (details.ok === false || details.success === false) return "failed"
  const r = String(details.result ?? details.outcome ?? "").toLowerCase()
  if (/^(fail|error|refus|denied|reject)/.test(r)) return "failed"
  if (/^(ok|success|done|applied)/.test(r)) return "ok"
  if (details.ok === true || details.success === true) return "ok"
  if (/(\.|_)(fail|failed|refused|denied|error)$/.test(action)) return "failed"
  return ""
}

export function shapeAudit(r: AuditRowIn): AuditEntry {
  const details = scrubDetails(asRecord(r.details))
  const by = typeof details.by === "string" ? details.by : typeof details.email === "string" ? details.email : null
  const tokenName = typeof details.tokenName === "string" ? details.tokenName : null
  return { id: r.id, at: r.createdAt.toISOString(), by, tokenName, action: r.action, resource: r.resource, result: resultOf(r.action, details), details }
}

/** Newest first, the signed-in person (or API token name) matching root     sshd         Nov 30 03:58 (192.168.2.212) when given, at most  rows. */
export function shapeAuditPage(rows: AuditRowIn[], opts: { who?: string; limit?: number }): { entries: AuditEntry[]; people: string[] } {
  const limit = Math.max(1, Math.min(AUDIT_PAGE_MAX, Math.floor(opts.limit ?? AUDIT_PAGE_MAX)))
  const all = rows.map(shapeAudit)
  const people = [...new Set(all.map(e => e.by).filter((x): x is string => !!x))].sort()
  const who = (opts.who ?? "").trim().toLowerCase()
  const entries = (who ? all.filter(e => (e.by ?? "").toLowerCase().includes(who) || (e.tokenName ?? "").toLowerCase().includes(who)) : all).slice(0, limit)
  return { entries, people }
}
