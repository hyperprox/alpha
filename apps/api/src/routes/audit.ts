// =============================================================================
//  HyperProx: audit trail page (/api/audit)
//
//    GET /api/audit?who=<email or token name>&limit=<1-200>   admin (lib/roles.ts), never an API token
//
//  Read-only: the last rows of the audit table, newest first, with the time each was written. Details are the
//  scrubbed ones the writers stored (names, ids, counts, outcomes; never a value under a secret-looking key).
// =============================================================================

import type { FastifyPluginAsync } from "fastify"
import { sendFailure } from "../lib/failure"
import { shapeAuditPage, AUDIT_PAGE_MAX } from "../lib/audit-read"

/** How far back a filter looks: the filter runs over these newest rows, not the whole table. */
const SCAN = 2000

export const auditRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get<{ Querystring: { who?: string; limit?: string } }>("/", async (req, reply) => {
    try {
      const rows = await fastify.prisma.auditLog.findMany({ orderBy: { createdAt: "desc" }, take: SCAN })
      const limit = Number(req.query.limit) || AUDIT_PAGE_MAX
      const page = shapeAuditPage(rows as any, { who: typeof req.query.who === "string" ? req.query.who.slice(0, 120) : "", limit })
      return { success: true, data: { ...page, readAt: new Date().toISOString(), scanned: rows.length } }
    } catch (e) {
      return sendFailure(reply.request, reply, e, "The audit log could not be read.")
    }
  })
}
