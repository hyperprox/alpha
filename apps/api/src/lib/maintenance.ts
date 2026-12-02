// =============================================================================
//  HyperProx is updating itself: the flag deploy.sh holds from the moment it has checked that nothing is running
//  until the new release has answered its health check (or the deploy failed or rolled back).
//
//  While it is set, the API starts nothing new: every change request except signing in is answered with a plain
//  "try again in a minute" (HTTP 503, code `updating`), and an Updates run does not start. This closes the window
//  between "nothing is running" and the restart, in which a job started by a person or by a schedule would be cut
//  off by the restart. A flag nobody removed (a deploy killed hard) expires on its own.
// =============================================================================

import fs from 'node:fs'

export const UPDATING_CODE = 'updating'
export const UPDATING_MESSAGE = 'HyperProx is updating itself. Start this again in a minute.'
/** A flag older than this is a leftover of a deploy that died, not an update in progress. */
export const FLAG_MAX_AGE_MS = 45 * 60_000

export const deployFlagPath = (): string => process.env.HYPERPROX_DEPLOY_FLAG || '/run/hyperprox-deploying'

/** True while deploy.sh holds the flag (and it is fresh). A missing or unreadable flag is "not updating". */
export function isUpdatingItself(now = Date.now()): boolean {
  try {
    const st = fs.statSync(deployFlagPath())
    return now - st.mtimeMs < FLAG_MAX_AGE_MS
  } catch { return false }
}

/** Requests that change something and are refused while updating: everything under /api except signing in. */
export function refusedWhileUpdating(method: string, url: string): boolean {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false
  const path = url.split('?')[0]
  if (!path.startsWith('/api/')) return false
  return !path.startsWith('/api/auth/')
}
