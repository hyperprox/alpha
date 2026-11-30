// Which requests start a VPN job, and how to send the last one again for one machine once its host key is pinned.

const MACHINE_JOB = /^\/api\/remote\/machines\/([^/]+)\/(?:tailscale|netbird)(?:\/(?:check|update|routing))?$/

/** Does this request start a job (so it can be run again after a host key is pinned)? */
export function isJobStart(path: string, method: string): boolean {
  if (method === 'POST' && path === '/api/remote/jobs') return true
  return (method === 'POST' || method === 'DELETE') && MACHINE_JOB.test(path)
}

/** The request to send again for one machine whose key was just pinned, or null when the last job was not for it. */
export function rerunFor(last: { path: string; method: string; body?: unknown } | null, machineId: string): { path: string; method: string; body?: unknown } | null {
  if (!last || !isJobStart(last.path, last.method)) return null
  if (last.path === '/api/remote/jobs') {
    const b = last.body as { machineIds?: string[] } | undefined
    if (!b?.machineIds?.includes(machineId)) return null
    return { ...last, body: { ...b, machineIds: [machineId] } }
  }
  const m = MACHINE_JOB.exec(last.path)
  return m && decodeURIComponent(m[1]) === machineId ? last : null
}
