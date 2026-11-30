// =============================================================================
//  HyperProx — the Catalogue standard, point 4: monitoring with alerts
//
//  An app is monitored when it is in HyperProx's list of app checks. HyperProx checks each one every minute (an HTTP
//  request that must answer with one of the recipe's healthy statuses, or a TCP connection for a service with no web
//  page) and publishes hyperprox_app_up{app,vmid,recipe} on the same endpoint Prometheus already scrapes
//  (/api/plugins/metrics). The default alert rule, CatalogueAppDown, is in config/prometheus/rules/apps.yml and
//  fires when a check has failed for five minutes; the alert forwarder sends it through your notification channels.
// =============================================================================

import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { wizardStore } from '../catalogue-store'

export interface AppCheck {
  vmid: number
  name: string
  recipeId: string
  /** http://<address>:<port><path> for an HTTP check; host:port for a TCP one. */
  url: string
  kind: 'http' | 'tcp'
  expect: number[]
  addedAt: string
  addedBy: string
}

export const ROW = 'standard:monitoring'
/** A service with no plain-HTTP page: it is checked by connecting. */
export const TCP_RECIPES: ReadonlySet<string> = new Set(['k3s', 'k3s-agent', '3proxy', 'proxmox-backup-server', 'haproxy'])

export const ALERT_NAME = 'CatalogueAppDown'
/** The rule file shipped with HyperProx; the fix makes sure Prometheus has loaded it. */
export const RULES_FILE = 'apps.yml'

export function checkFor(recipe: { id: string; name: string; port: number; healthPath: string; expectStatus: number[] }, g: { vmid: number; ip: string; hostname?: string }, by: string, now = new Date()): AppCheck {
  const tcp = TCP_RECIPES.has(recipe.id)
  return {
    vmid: g.vmid, name: g.hostname ? `${recipe.name} (${g.hostname})` : `${recipe.name} ${g.vmid}`, recipeId: recipe.id,
    kind: tcp ? 'tcp' : 'http', url: tcp ? `${g.ip}:${recipe.port}` : `http://${g.ip}:${recipe.port}${recipe.healthPath}`,
    expect: recipe.expectStatus, addedAt: now.toISOString(), addedBy: by,
  }
}

export async function readChecks(): Promise<AppCheck[]> {
  const r = await wizardStore().get(ROW).catch(() => null)
  const a = r?.kind === 'setting' ? (r.data as { checks?: AppCheck[] })?.checks : null
  return Array.isArray(a) ? a : []
}

async function writeChecks(checks: AppCheck[]): Promise<void> {
  await wizardStore().put({ id: ROW, kind: 'setting', owner: 'system', data: { checks }, expiresAt: null })
}

export async function addCheck(c: AppCheck): Promise<void> {
  const cur = await readChecks()
  await writeChecks([...cur.filter(x => x.vmid !== c.vmid), c].sort((a, b) => a.vmid - b.vmid))
}

export async function removeCheck(vmid: number): Promise<boolean> {
  const cur = await readChecks()
  if (!cur.some(x => x.vmid === vmid)) return false
  await writeChecks(cur.filter(x => x.vmid !== vmid))
  return true
}

// ── The probe ───────────────────────────────────────────────────────────────

export interface ProbeResult { up: boolean; at: number; detail: string }
const LAST = new Map<number, ProbeResult>()
export const lastResult = (vmid: number) => LAST.get(vmid)

export async function probe(c: AppCheck, timeoutMs = 8000): Promise<ProbeResult> {
  const at = Date.now()
  if (c.kind === 'tcp') {
    const [host, port] = [c.url.slice(0, c.url.lastIndexOf(':')), Number(c.url.slice(c.url.lastIndexOf(':') + 1))]
    return new Promise<ProbeResult>(resolve => {
      const s = net.connect({ host, port, timeout: timeoutMs })
      s.once('connect', () => { s.destroy(); resolve({ up: true, at, detail: `${c.url} accepts connections` }) })
      s.once('timeout', () => { s.destroy(); resolve({ up: false, at, detail: `${c.url} did not answer` }) })
      s.once('error', e => { s.destroy(); resolve({ up: false, at, detail: `${c.url}: ${e.message}` }) })
    })
  }
  try {
    const r = await fetch(c.url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) })
    const ok = c.expect.includes(r.status)
    return { up: ok, at, detail: ok ? `${c.url} answered ${r.status}` : `${c.url} answered ${r.status}, not one of ${c.expect.join('/')}` }
  } catch (e: any) { return { up: false, at, detail: `${c.url}: ${e?.cause?.code ?? e?.message ?? 'no answer'}` } }
}

export async function runProbes(checks?: AppCheck[]): Promise<void> {
  const list = checks ?? await readChecks()
  const ids = new Set(list.map(c => c.vmid))
  for (const k of [...LAST.keys()]) if (!ids.has(k)) LAST.delete(k)
  // Four at a time: a minute is plenty and the API stays quiet.
  for (let i = 0; i < list.length; i += 4) await Promise.all(list.slice(i, i + 4).map(async c => { LAST.set(c.vmid, await probe(c)) }))
}

let timer: NodeJS.Timeout | null = null
/** Starts the one-minute checks. Returns the stop function. */
export function startProbes(log: (m: string) => void = () => {}): () => void {
  if (timer) return () => {}
  const tick = () => { void runProbes().catch(e => log(`[app-checks] ${e?.message ?? e}`)) }
  timer = setInterval(tick, 60_000); timer.unref?.()
  setTimeout(tick, 15_000).unref?.()
  return () => { if (timer) clearInterval(timer); timer = null }
}

const lab = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ')

/** Gauges for Prometheus, appended to /api/plugins/metrics. A check not yet run says nothing. */
export async function exposition(): Promise<string> {
  try {
    const checks = await readChecks()
    const rows = checks.filter(c => LAST.has(c.vmid))
    if (!rows.length) return ''
    const out = ['# HELP hyperprox_app_up A Catalogue app answered its last check (1) or not (0).', '# TYPE hyperprox_app_up gauge']
    for (const c of rows) out.push(`hyperprox_app_up{app="${lab(c.name)}",vmid="${c.vmid}",recipe="${lab(c.recipeId)}"} ${LAST.get(c.vmid)!.up ? 1 : 0}`)
    return out.join('\n') + '\n'
  } catch { return '' }
}

/** The default alert rule, as the file holds it (a test keeps the two the same). */
export const RULES_YAML = `groups:
  - name: hyperprox-catalogue-apps
    rules:
      - alert: ${ALERT_NAME}
        expr: hyperprox_app_up == 0
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: "{{ $labels.app }} (guest {{ $labels.vmid }}) is not answering"
          description: "HyperProx's check of {{ $labels.app }} has failed for five minutes."
`

export const rulesDir = (env: NodeJS.ProcessEnv = process.env) => path.join(env.HYPERPROX_DIR || '/opt/hyperprox', 'config/prometheus/rules')

/** The default alert rule file, present and loaded. Writes it only when it is missing (a fresh tree has it from git). */
export async function ensureRules(reload: () => Promise<void>, dir = rulesDir()): Promise<string> {
  const p = path.join(dir, RULES_FILE)
  let wrote = false
  if (!fs.existsSync(p)) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(p, RULES_YAML, { mode: 0o644 }); fs.chmodSync(p, 0o644); wrote = true }
  await reload()
  return wrote ? `Added the ${RULES_FILE} alert rule (CatalogueAppDown) and asked Prometheus to load it.` : 'The CatalogueAppDown alert rule is in place.'
}

