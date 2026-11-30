// =============================================================================
//  HyperProx — Storage: space, production wiring
//
//  A Ceph node reached over its saved node login (the same login Updates uses, audited), Prometheus on this machine, and the
//  Arr Stack plug-in's endpoints for Sonarr, Radarr and Lidarr. Home cluster only: a remote cluster's nodes are reached
//  through the remote-access path, which this reading does not use yet.
// =============================================================================

import { livePve } from '../pve-env'
import { resolveCephMonNode } from '../ceph'
import { isRemoteContext } from '../clusters/context'
import { nodeExec } from '../node-exec'
import { auditCredentialUse, auditOrThrow } from '../audit'
import { prometheusBase } from '../service-health'
import { findPlugin } from '../../plugins'
import { pluginEndpointClient } from '../plugin-host'
import { SpaceRefusal, SpaceService, type SpaceDeps } from './service'

const AUDIT_EVERY_MS = 10 * 60_000
let lastAudit = 0

async function nodeAddress(node: string): Promise<string> {
  const rows = await livePve().fetchStrict<any[]>('/cluster/status')
  const ip = (Array.isArray(rows) ? rows : []).find(r => r?.type === 'node' && r.name === node)?.ip
  if (!ip) throw new Error(`Proxmox lists no address for node ${node}, so HyperProx will not connect to it by name.`)
  return String(ip)
}

async function promGet(path: string, params: Record<string, string>): Promise<any> {
  const url = `${prometheusBase()}${path}?${new URLSearchParams(params)}`
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) })
  if (!res.ok) throw new Error(`Prometheus answered ${res.status}.`)
  const j: any = await res.json()
  if (j?.status !== 'success') throw new Error('Prometheus did not return a result.')
  return j.data?.result ?? []
}

export function productionDeps(): SpaceDeps {
  return {
    now: () => Date.now(),
    async run(script, timeoutMs, purpose) {
      if (isRemoteContext()) throw new SpaceRefusal(501, 'home_only', 'This reading covers the home cluster only for now.')
      const node = await resolveCephMonNode(livePve())
      const now = Date.now()
      if (purpose === 'action' || now - lastAudit >= AUDIT_EVERY_MS) {
        lastAudit = now
        await auditCredentialUse('node_login.use', `node:${node}`, { purpose: purpose === 'action' ? 'storage: empty a recycle bin' : 'storage: space reading (read-only)' })
      }
      const r = await nodeExec(node, 'bash -s', {
        host: nodeAddress, timeoutMs, input: script, maxOutputBytes: 8 * 1024 * 1024,
        noLogin: n => new Error(`No saved login for node ${n}. Add one under Settings → Setup checklist (Add node login) to read space from the nodes.`),
      })
      if (r.timedOut) throw new Error(`Node ${node} did not finish in time.`)
      return { code: r.code, output: r.output, node }
    },
    prom: q => promGet('/api/v1/query', { query: q }),
    promRange: (q, from, to, step) => promGet('/api/v1/query_range', { query: q, start: String(from / 1000), end: String(to / 1000), step: String(step) }),
    async arr(app) {
      const p = findPlugin('arrstack'); if (!p) return null
      return pluginEndpointClient(p, app === 'sonarr' ? 'default' : app)
    },
    async guests() {
      const rows = await livePve().fetchNode<any[]>('/cluster/resources?type=vm')
      return new Map((Array.isArray(rows) ? rows : []).filter(r => Number.isFinite(Number(r?.vmid))).map(r => [Number(r.vmid), { name: String(r.name ?? ''), type: String(r.type ?? '') }]))
    },
    audit: (action, details) => auditOrThrow(action, 'storage:space', details),
  }
}

let shared: SpaceService | null = null
export function currentSpaceService(): SpaceService { return shared ??= new SpaceService(productionDeps()) }
export function setSpaceService(s: SpaceService | null): void { shared = s }
