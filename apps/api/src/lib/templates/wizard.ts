// =============================================================================
//  HyperProx — Templates: the "Create from template" wizard and the cloud-image quick start
//
//  plan()  checks every value against the cluster as it is now and holds the plan server-side.
//  apply() runs exactly what the plan holds, as a tracked job with live output. The page sends only the plan's id.
//
//  Order matters: the generated login goes to the vault BEFORE the guest exists, and a guest that fails half-way is
//  left in place and named (never destroyed on the person's behalf). Nothing here reads a secret back out.
// =============================================================================

import { randomUUID } from 'node:crypto'
import type { ClusterView, LiveRead } from '../catalogue-installer'
import { checkIdentity } from '../catalogue-installer'
import { namingPolicy, type NamingSettings } from '../naming'
import type { VmidRule } from '../wizard-placement'
import { scoreNodes, recommend } from '../wizard-placement'
import { generatePassword, generateSshKey } from './keys'
import { CI_USER, checksumFromSums, CLOUD_IMAGES, ctNet0, ipConfig0, isPublicKey, parseVolid, rewriteVmNet } from './model'
import { downloadUrl, formBody as form, guestRows, TemplateRefusal, targets, waitTask, type Pve } from './service'

const enc = encodeURIComponent
const NAME = /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/
const DNS = /^\s*\d{1,3}(\.\d{1,3}){3}(\s*[ ,]\s*\d{1,3}(\.\d{1,3}){3})*\s*$/

export interface TplDeps {
  pve: Pve
  cluster(): Promise<{ view: ClusterView; live: LiveRead; rule: VmidRule; naming: NamingSettings | null }>
  vaultOpen(): Promise<boolean>
  saveSecrets(category: string, provider: string, values: Record<string, string>): Promise<void>
  deleteSecrets(category: string, provider: string): Promise<void>
  audit(action: string, resource: string, details: Record<string, unknown>): Promise<void>
  fetchText(url: string): Promise<string>
  sleep(ms: number): Promise<void>
  /** Mark work as running so a deploy waits for it; returns the function that ends the mark. */
  busy(id: string, label: string, guest: { kind: 'lxc' | 'qemu'; vmid: number }): () => void
  busyGuests(): number[]
}

export type Access = 'password' | 'ssh-key' | 'both' | 'none'

export interface PlanInput {
  kind: 'ct' | 'vm'
  node: string; vmid: number; name: string
  /** A container: the template volume (storage:vztmpl/file). A VM: the template's ID. */
  source: string
  cores: number; memoryMb: number; diskGb?: number; storage: string
  bridge: string; ip: string; gateway?: string; dns?: string; vlan?: number
  namingConfirm?: string
  access: Access
  /** Cloud-init user for a VM; a container always uses root. */
  ciUser?: string
  /** A key the person pasted. Without one, a new key pair is made when access asks for a key. */
  publicKey?: string
  start: boolean
  ha: boolean
  backupJob?: string
  linked?: boolean
}

export interface StepState { id: string; label: string; status: 'pending' | 'running' | 'done' | 'failed' | 'skipped'; output?: string }
export interface Plan { id: string; owner: string; expires: number; used: boolean; input: PlanInput; lines: string[]; warnings: string[]; vault: string | null; steps: Array<{ id: string; label: string }>; override?: unknown; cloud?: CloudPlan }
export interface JobState {
  jobId: string; owner: string; title: string; status: 'running' | 'done' | 'failed'; steps: StepState[]; log: string[]
  vmid: number; node: string; kind: 'ct' | 'vm'; error?: string; startedAt: number; endedAt?: number; vault?: string
}

const PLANS = new Map<string, Plan>()
const JOBS = new Map<string, JobState>()
export const PLAN_TTL_MS = 10 * 60_000
export const getJob = (id: string) => JOBS.get(id)
export const clearTemplateState = () => { PLANS.clear(); JOBS.clear() }

const sweep = (now: number) => { for (const [k, p] of PLANS) if (p.expires < now) PLANS.delete(k) }
export const vaultProvider = (kind: 'ct' | 'vm', vmid: number) => `guest-${kind}-${vmid}`

const wantsPassword = (a: Access) => a === 'password' || a === 'both'
const wantsKey = (a: Access) => a === 'ssh-key' || a === 'both'

function stepsFor(i: PlanInput, needsVault: boolean): Plan['steps'] {
  const s: Plan['steps'] = [{ id: 'check', label: 'Check the cluster again' }]
  if (needsVault) s.push({ id: 'vault', label: 'Save the login in the vault' })
  s.push(i.kind === 'ct' ? { id: 'create', label: 'Create the container' } : { id: 'clone', label: `Clone the template (${i.linked ? 'linked' : 'full copy'})` })
  if (i.kind === 'vm') s.push({ id: 'configure', label: 'Set size, network and login' })
  if (i.start) s.push({ id: 'start', label: 'Start it' })
  if (i.ha) s.push({ id: 'ha', label: 'Add to high availability' })
  if (i.backupJob) s.push({ id: 'backup', label: `Add to backup job ${i.backupJob}` })
  return s
}

/** Where a new guest of this size fits best: the placement advisor's own scoring, one line. */
export function suggestNode(view: ClusterView, need: { cores: number; memoryMb: number; diskGb: number; storage?: string }): { node: string; reason: string; storage: string } | null {
  return recommend(scoreNodes(view.nodes, view.storages, need), view.nodes)
}

function clean(raw: any): PlanInput {
  const n = (x: unknown) => (typeof x === 'number' ? x : typeof x === 'string' && x.trim() ? Number(x) : NaN)
  const s = (x: unknown) => (typeof x === 'string' ? x.trim() : '')
  const access: Access = ['password', 'ssh-key', 'both', 'none'].includes(raw?.access) ? raw.access : 'none'
  return {
    kind: raw?.kind === 'vm' ? 'vm' : 'ct', node: s(raw?.node), vmid: n(raw?.vmid), name: s(raw?.name).toLowerCase(), source: s(raw?.source),
    cores: n(raw?.cores), memoryMb: n(raw?.memoryMb), ...(raw?.diskGb !== undefined && raw.diskGb !== '' ? { diskGb: n(raw.diskGb) } : {}),
    storage: s(raw?.storage), bridge: s(raw?.bridge), ip: s(raw?.ip) || 'dhcp',
    ...(s(raw?.gateway) ? { gateway: s(raw.gateway) } : {}), ...(s(raw?.dns) ? { dns: s(raw.dns) } : {}),
    ...(raw?.vlan !== undefined && raw.vlan !== null && raw.vlan !== '' ? { vlan: n(raw.vlan) } : {}),
    ...(s(raw?.namingConfirm) ? { namingConfirm: s(raw.namingConfirm).slice(0, 64) } : {}),
    access, ...(s(raw?.ciUser) ? { ciUser: s(raw.ciUser) } : {}), ...(s(raw?.publicKey) ? { publicKey: s(raw.publicKey).slice(0, 2000) } : {}),
    start: raw?.start !== false, ha: raw?.ha === true, ...(s(raw?.backupJob) ? { backupJob: s(raw.backupJob) } : {}), linked: raw?.linked === true,
  }
}

export async function plan(d: TplDeps, rawInput: unknown, owner: string, now = Date.now()): Promise<{ plan?: Plan; errors: string[]; warnings: string[] }> {
  sweep(now)
  const i = clean(rawInput)
  const errors: string[] = [], warnings: string[] = []
  const int = (v: unknown, lo: number, hi: number) => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi
  if (!NAME.test(i.name)) errors.push('The name must be letters, digits and dashes, starting and ending with a letter or digit.')
  if (!int(i.cores, 1, 128)) errors.push('Cores must be a whole number from 1 to 128.')
  if (!int(i.memoryMb, 16, 4_194_304)) errors.push('Memory must be a whole number of MB (at least 16).')
  if (i.diskGb !== undefined && !int(i.diskGb, 1, 65_536)) errors.push('Disk size must be a whole number of GB.')
  if (i.kind === 'ct' && !int(i.diskGb, 1, 65_536)) errors.push('A container needs a disk size in GB.')
  if (i.vlan !== undefined && !int(i.vlan, 1, 4094)) errors.push('The VLAN tag must be 1 to 4094.')
  if (i.dns && !DNS.test(i.dns)) errors.push('DNS servers are IPv4 addresses separated by commas or spaces.')
  if (!/^[A-Za-z][A-Za-z0-9_.-]{0,14}$/.test(i.bridge)) errors.push('Pick a network bridge.')
  if (i.publicKey && !isPublicKey(i.publicKey)) errors.push('That is not an SSH public key line (ssh-ed25519 AAAA… or ssh-rsa AAAA…).')
  if (i.ciUser && !CI_USER.test(i.ciUser)) errors.push('The user name must be lower-case letters, digits, dash or underscore.')
  if (i.kind === 'ct') {
    const p = parseVolid(i.source)
    if (!p || p.content !== 'vztmpl') errors.push('Pick a container template.')
  } else if (!/^\d{3,9}$/.test(i.source)) errors.push('Pick a VM template.')
  if (errors.length) return { errors, warnings }

  const { view, live, rule, naming } = await d.cluster()
  const node = view.nodes.find(n => n.node === i.node)
  if (!node || !node.online) return { errors: [`${i.node} is not an online node.`], warnings }
  if (view.guests.some(g => g.name.toLowerCase() === i.name)) warnings.push(`A guest called ${i.name} already exists. Proxmox allows it, but it makes the two hard to tell apart.`)

  const ident = await checkIdentity({ node: i.node, bridge: i.bridge, vmid: i.vmid, ip: i.ip, gateway: i.gateway }, view, rule, live)
  if (ident.vmid && !ident.vmid.free) errors.push(ident.vmid.problem ?? `ID ${i.vmid} is taken.`)
  for (const p of ident.ip?.problems ?? []) errors.push(p)
  for (const u of ident.ip?.unknowns ?? []) warnings.push(u)
  const policy = namingPolicy(naming, { node: i.node, vmid: i.vmid, ip: i.ip, bridge: i.bridge }, i.namingConfirm)
  errors.push(...policy.errors); warnings.push(...policy.warnings)
  if (i.ip !== 'dhcp' && !i.gateway) warnings.push('No gateway given: the guest will not reach other networks.')
  if (!node.bridges.some(b => b.iface === i.bridge)) errors.push(`${i.node} has no bridge ${i.bridge}.`)

  // The source and the storage, as the node has them now.
  const rows = await guestRows(d.pve, false)
  let lines: string[] = []
  let wantsCloudInit = false
  if (i.kind === 'ct') {
    const p = parseVolid(i.source)!
    const have = await d.pve.fetchStrict<any[]>(`/nodes/${enc(i.node)}/storage/${enc(p.storage)}/content?content=vztmpl`).catch(() => null)
    if (!have || !have.some(c => c.volid === i.source)) errors.push(`${p.file} is not on ${p.storage} (or ${i.node} cannot read it). Download it first.`)
    const rt = await targets(d.pve, 'rootdir')
    if (!rt.some(t => t.storage === i.storage && (t.node === i.node || t.shared))) errors.push(`${i.storage} cannot hold a container disk on ${i.node}.`)
    lines = [`Create container ${i.vmid} "${i.name}" on ${i.node} from ${p.file}`, `${i.cores} cores, ${i.memoryMb} MB RAM, ${i.diskGb} GB on ${i.storage}`]
  } else {
    const src = rows.find(g => String(g.vmid) === i.source)
    if (!src || src.type !== 'qemu' || src.template !== 1) errors.push(`VM ${i.source} is not a template.`)
    else {
      const cfg = await d.pve.fetchStrict<Record<string, unknown>>(`/nodes/${enc(src.node)}/qemu/${src.vmid}/config`).catch(() => null)
      wantsCloudInit = Object.values(cfg ?? {}).some(v => typeof v === 'string' && /cloudinit/.test(v))
      if (!wantsCloudInit && i.access !== 'none') { warnings.push('This template has no cloud-init drive, so a login cannot be set for it. The clone keeps the template\'s own.'); i.access = 'none' }
      if (i.linked && (src.node !== i.node)) warnings.push(`A linked clone on ${i.node} needs the template's disk on shared storage; Proxmox will say if it is not.`)
      if (!i.linked && !i.storage) errors.push('Pick the storage for the copy.')
    }
    lines = [`${i.linked ? 'Linked' : 'Full'} clone of template ${i.source} into VM ${i.vmid} "${i.name}" on ${i.node}`, `${i.cores} cores, ${i.memoryMb} MB RAM${i.diskGb ? `, disk grown to ${i.diskGb} GB` : ''}${i.storage && !i.linked ? ` on ${i.storage}` : ''}`]
  }
  lines.push(`Network: ${i.bridge}${i.vlan ? ` tag ${i.vlan}` : ''}, ${i.ip === 'dhcp' ? 'DHCP' : i.ip}${i.gateway ? ` via ${i.gateway}` : ''}`)

  // The login.
  let vault: string | null = null
  if (i.access !== 'none') {
    if (!await d.vaultOpen().catch(() => false)) errors.push('The vault is locked, so a generated login cannot be kept. Sign in to unlock it, or choose "no login".')
    vault = `${wantsPassword(i.access) ? 'a password' : ''}${i.access === 'both' ? ' and ' : ''}${wantsKey(i.access) && !i.publicKey ? 'a new SSH key pair' : wantsKey(i.access) ? 'your public key' : ''}`
    lines.push(`Login: ${vault}, saved in the vault as apps/${vaultProvider(i.kind, i.vmid)}`)
  }

  // HA and backups.
  if (i.ha) {
    const ha = await d.pve.fetchStrict<any[]>('/cluster/ha/resources').catch(() => null)
    if (!ha) errors.push('HA could not be read, so it cannot be changed safely.')
    else if (ha.some(r => r.sid === `${i.kind === 'ct' ? 'ct' : 'vm'}:${i.vmid}`)) errors.push(`${i.kind === 'ct' ? 'ct' : 'vm'}:${i.vmid} is already in HA.`)
    else lines.push('Add to high availability (started)')
  }
  if (i.backupJob) {
    const jobs = await d.pve.fetchStrict<any[]>('/cluster/backup').catch(() => null)
    const j = jobs?.find(x => x.id === i.backupJob)
    if (!j) errors.push(`No backup job ${i.backupJob}.`)
    else if (j.all || j.pool || !j.vmid) errors.push(`Backup job ${i.backupJob} picks guests by rule (all or a pool), not by list, so there is nothing to add this one to.`)
    else lines.push(`Add ${i.vmid} to backup job ${i.backupJob}`)
  }
  if (i.start) lines.push('Start it when it is created')
  if (errors.length) return { errors, warnings }

  const p: Plan = { id: randomUUID(), owner, expires: now + PLAN_TTL_MS, used: false, input: i, lines, warnings, vault, steps: stepsFor(i, i.access !== 'none'), ...(policy.override ? { override: policy.override } : {}) }
  PLANS.set(p.id, p)
  return { plan: p, errors, warnings }
}

export function getPlan(id: string, owner: string): Plan | undefined {
  const p = PLANS.get(id)
  return p && p.owner === owner ? p : undefined
}

/** Start a held plan. Returns at once with the job; the work goes on in the background. */
export async function apply(d: TplDeps, id: string, owner: string, now = Date.now()): Promise<{ job: JobState; done: Promise<void> }> {
  const p = getPlan(id, owner)
  if (!p) throw new TemplateRefusal(404, 'not_found', 'No such plan. It may have expired; plan it again.')
  if (p.used) throw new TemplateRefusal(409, 'used', 'This plan was already run.')
  if (p.expires < now) { PLANS.delete(id); throw new TemplateRefusal(410, 'expired', 'This plan expired. Plan it again.') }
  const i = p.input
  const vmids = [i.vmid, ...(i.kind === 'vm' ? [Number(i.source)] : [])]
  if (d.busyGuests().some(v => vmids.includes(v))) throw new TemplateRefusal(409, 'busy', 'Something else is already working on one of these guests. Try again when it finishes.')
  p.used = true
  const job: JobState = {
    jobId: randomUUID(), owner, title: `${i.kind === 'ct' ? 'Container' : 'VM'} ${i.vmid} "${i.name}"`, status: 'running', kind: i.kind, vmid: i.vmid, node: i.node,
    steps: p.steps.map(s => ({ ...s, status: 'pending' as const })), log: [], startedAt: now,
  }
  JOBS.set(job.jobId, job)
  const done = run(d, p, job).catch(() => undefined)
  return { job, done }
}

const say = (job: JobState, line: string) => { job.log.push(line.slice(0, 400)); if (job.log.length > 600) job.log.splice(0, job.log.length - 600) }

async function run(d: TplDeps, p: Plan, job: JobState): Promise<void> {
  const i = p.input
  const end = d.busy(`templates-${job.jobId}`, `Creating ${job.title}`, { kind: i.kind === 'ct' ? 'lxc' : 'qemu', vmid: i.vmid })
  let created = false, vaultMade = false
  const provider = vaultProvider(i.kind, i.vmid)
  const secrets: Record<string, string> = {}
  const step = async (id: string, fn: () => Promise<string | void>) => {
    const s = job.steps.find(x => x.id === id)
    if (!s) return
    s.status = 'running'; say(job, `== ${s.label}`)
    try { const out = await fn(); s.status = 'done'; if (out) { s.output = out; say(job, out) } }
    catch (e: any) { s.status = 'failed'; s.output = String(e?.message ?? e); say(job, `FAILED: ${s.output}`); throw e }
  }
  const sid = `${i.kind === 'ct' ? 'ct' : 'vm'}:${i.vmid}`
  try {
    await d.audit('templates.create.start', sid, { by: job.owner, node: i.node, name: i.name, source: i.source, ip: i.ip, ...(p.override ? { override: p.override } : {}) })
    await step('check', async () => {
      const { view, live, rule } = await d.cluster()
      const ident = await checkIdentity({ node: i.node, bridge: i.bridge, vmid: i.vmid, ip: i.ip, gateway: i.gateway }, view, rule, live)
      if (ident.vmid && !ident.vmid.free) throw new Error(ident.vmid.problem ?? `ID ${i.vmid} is now taken.`)
      if (ident.ip?.problems.length) throw new Error(ident.ip.problems.join(' '))
      return `ID ${i.vmid}${i.ip === 'dhcp' ? '' : ` and ${i.ip}`} are still free.`
    })
    await step('vault', async () => {
      if (wantsPassword(i.access)) secrets.root_password = generatePassword()
      if (wantsKey(i.access)) {
        if (i.publicKey) secrets.ssh_public_key = i.publicKey
        else { const k = generateSshKey(`hyperprox-${i.name}`); secrets.ssh_public_key = k.publicKey; secrets.ssh_private_key = k.privateKey }
      }
      secrets.user = i.kind === 'ct' ? 'root' : i.ciUser || 'user'
      secrets.guest = `${sid} ${i.name}`
      await d.saveSecrets('apps', provider, secrets)
      vaultMade = true
      return `Saved apps/${provider} in the vault (${Object.keys(secrets).filter(k => !['user', 'guest'].includes(k)).join(', ')}).`
    })

    if (i.kind === 'ct') {
      await step('create', async () => {
        const body: Record<string, string | number | boolean | undefined> = {
          vmid: i.vmid, hostname: i.name, ostemplate: i.source, storage: i.storage, rootfs: `${i.storage}:${i.diskGb}`, memory: i.memoryMb, cores: i.cores, swap: Math.min(i.memoryMb, 512),
          net0: ctNet0(i), unprivileged: true, start: false, onboot: false, features: 'nesting=1', nameserver: i.dns?.replace(/[ ,]+/g, ' ').trim(),
          password: secrets.root_password, 'ssh-public-keys': secrets.ssh_public_key, description: `Created by HyperProx Templates (${job.jobId})`,
          tags: /turnkey/i.test(i.source) ? 'turnkey' : undefined,
        }
        const upid = await d.pve.fetchStrict<string>(`/nodes/${enc(i.node)}/lxc`, 'POST', form(body))
        created = true
        await waitTask(d.pve, i.node, upid, 10 * 60_000, undefined, d.sleep)
        return `Container ${i.vmid} created.`
      })
    } else {
      await step('clone', async () => {
        const src = (await guestRows(d.pve, false)).find(g => String(g.vmid) === i.source)
        if (!src) throw new Error(`Template ${i.source} is gone.`)
        const upid = await d.pve.fetchStrict<string>(`/nodes/${enc(src.node)}/qemu/${src.vmid}/clone`, 'POST', form({
          newid: i.vmid, name: i.name, full: !i.linked, target: src.node !== i.node ? i.node : undefined, storage: !i.linked && i.storage ? i.storage : undefined,
          description: `Created by HyperProx Templates (${job.jobId})`,
        }))
        created = true
        await waitTask(d.pve, src.node, upid, 60 * 60_000, t => { if (t.percent !== null) say(job, `copying ${t.percent}%`) }, d.sleep)
        return `VM ${i.vmid} cloned from ${i.source}.`
      })
      await step('configure', async () => {
        const cfg = await d.pve.fetchStrict<Record<string, string>>(`/nodes/${enc(i.node)}/qemu/${i.vmid}/config`)
        const ci = Object.values(cfg).some(v => typeof v === 'string' && /cloudinit/.test(v))
        const set: Record<string, string | number | undefined> = { cores: i.cores, memory: i.memoryMb, net0: rewriteVmNet(cfg.net0, i) }
        if (ci) {
          set.ipconfig0 = ipConfig0(i); set.nameserver = i.dns?.replace(/[ ,]+/g, ' ').trim()
          if (i.access !== 'none') set.ciuser = secrets.user
          if (secrets.root_password) set.cipassword = secrets.root_password
          if (secrets.ssh_public_key) set.sshkeys = enc(secrets.ssh_public_key + '\n')
        }
        await d.pve.fetchStrict(`/nodes/${enc(i.node)}/qemu/${i.vmid}/config`, 'PUT', form(set))
        if (i.diskGb) {
          const disk = Object.keys(cfg).find(k => /^(scsi|virtio|sata)0$/.test(k)) ?? Object.keys(cfg).find(k => /^(scsi|virtio|sata)\d+$/.test(k) && !/cloudinit|cdrom/.test(cfg[k]))
          if (disk) await d.pve.fetchStrict(`/nodes/${enc(i.node)}/qemu/${i.vmid}/resize`, 'PUT', form({ disk, size: `${i.diskGb}G` }))
        }
        return ci ? 'Applied size, network and cloud-init login.' : 'Applied size and network (no cloud-init drive, so the login is the template\'s).'
      })
    }
    if (i.start) {
      await step('start', async () => {
        const upid = await d.pve.fetchStrict<string>(`/nodes/${enc(i.node)}/${i.kind === 'ct' ? 'lxc' : 'qemu'}/${i.vmid}/status/start`, 'POST', '')
        await waitTask(d.pve, i.node, upid, 5 * 60_000, undefined, d.sleep)
        return 'Started.'
      })
    }
    if (i.ha) {
      await step('ha', async () => {
        await d.pve.fetchStrict('/cluster/ha/resources', 'POST', form({ sid, state: i.start ? 'started' : 'stopped', comment: 'Added by HyperProx Templates' }))
        const back = await d.pve.fetchStrict<any[]>('/cluster/ha/resources')
        if (!back.some(r => r.sid === sid)) throw new Error('HA did not list it afterwards.')
        return `${sid} is in HA (read back).`
      })
    }
    if (i.backupJob) {
      await step('backup', async () => {
        const j = (await d.pve.fetchStrict<any[]>('/cluster/backup')).find(x => x.id === i.backupJob)
        if (!j || j.all || j.pool || !j.vmid) throw new Error(`Backup job ${i.backupJob} is no longer a list of guests.`)
        const list = String(j.vmid).split(',').map(x => x.trim()).filter(Boolean)
        if (!list.includes(String(i.vmid))) list.push(String(i.vmid))
        await d.pve.fetchStrict(`/cluster/backup/${enc(i.backupJob!)}`, 'PUT', form({ vmid: list.join(',') }))
        const back = (await d.pve.fetchStrict<any[]>('/cluster/backup')).find(x => x.id === i.backupJob)
        if (!String(back?.vmid ?? '').split(',').map(x => x.trim()).includes(String(i.vmid))) throw new Error('The backup job did not list it afterwards.')
        return `Backup job ${i.backupJob} now lists ${i.vmid} (read back).`
      })
    }
    job.status = 'done'
    say(job, `Done. ${sid} "${i.name}" is ready${p.vault ? '; its login is in the vault' : ''}.`)
    await d.audit('templates.create.done', sid, { by: job.owner, node: i.node, name: i.name }).catch(() => undefined)
  } catch (e: any) {
    job.status = 'failed'; job.error = String(e?.message ?? e)
    if (!created && vaultMade) { await d.deleteSecrets('apps', provider).then(() => say(job, 'The vault item made for it was removed (nothing was created).')).catch(() => undefined) }
    else if (created) say(job, `${sid} was created but a later step failed. It was left as it is for you to look at; nothing was destroyed.${vaultMade ? ` Its login is in the vault as apps/${provider}.` : ''}`)
    await d.audit('templates.create.failed', sid, { by: job.owner, error: job.error.slice(0, 300), created }).catch(() => undefined)
  } finally {
    for (const s of job.steps) if (s.status === 'pending') s.status = 'skipped'
    job.endedAt = Date.now(); end()
  }
}

// ── cloud image quick start ──────────────────────────────────────────────────

export interface CloudInput { imageId: string; node: string; vmid: number; name: string; storage: string; importStorage: string; cores: number; memoryMb: number; diskGb: number; bridge: string; ciUser: string; access: 'ssh-key' | 'password' | 'both'; publicKey?: string }
export interface CloudPlan { input: CloudInput; url: string; checksum: string; algorithm: string; file: string }

/** Plan a cloud-init template: read the publisher's checksum, check the target, hold it. */
export async function planCloud(d: TplDeps, raw: any, owner: string, now = Date.now()): Promise<{ plan?: Plan; errors: string[] }> {
  sweep(now)
  const n = (x: unknown) => (typeof x === 'number' ? x : Number(x))
  const s = (x: unknown) => (typeof x === 'string' ? x.trim() : '')
  const i: CloudInput = { imageId: s(raw?.imageId), node: s(raw?.node), vmid: n(raw?.vmid), name: s(raw?.name).toLowerCase(), storage: s(raw?.storage), importStorage: s(raw?.importStorage), cores: n(raw?.cores) || 2, memoryMb: n(raw?.memoryMb) || 2048, diskGb: n(raw?.diskGb) || 10, bridge: s(raw?.bridge), ciUser: s(raw?.ciUser), access: raw?.access === 'password' ? 'password' : raw?.access === 'both' ? 'both' : 'ssh-key', ...(s(raw?.publicKey) ? { publicKey: s(raw.publicKey) } : {}) }
  const errors: string[] = []
  const img = CLOUD_IMAGES.find(x => x.id === i.imageId)
  if (!img) errors.push('Pick a cloud image.')
  if (!NAME.test(i.name)) errors.push('The name must be letters, digits and dashes.')
  if (!CI_USER.test(i.ciUser || img?.defaultUser || '')) errors.push('The user name must be lower-case letters, digits, dash or underscore.')
  if (i.publicKey && !isPublicKey(i.publicKey)) errors.push('That is not an SSH public key line.')
  if (!Number.isInteger(i.cores) || i.cores < 1 || i.cores > 128) errors.push('Cores must be 1 to 128.')
  if (!Number.isInteger(i.memoryMb) || i.memoryMb < 256) errors.push('Memory must be at least 256 MB.')
  if (!Number.isInteger(i.diskGb) || i.diskGb < 2 || i.diskGb > 65_536) errors.push('Disk must be at least 2 GB.')
  if (!/^[A-Za-z][A-Za-z0-9_.-]{0,14}$/.test(i.bridge)) errors.push('Pick a network bridge.')
  if (errors.length || !img) return { errors }
  i.ciUser = i.ciUser || img.defaultUser
  const { view } = await d.cluster()
  if (!view.nodes.some(x => x.node === i.node && x.online)) errors.push(`${i.node} is not an online node.`)
  if (view.guests.some(g => g.vmid === i.vmid)) errors.push(`ID ${i.vmid} is already used.`)
  const imp = await targets(d.pve, 'import')
  if (!imp.some(t => t.storage === i.importStorage && (t.node === i.node || t.shared))) errors.push(`${i.importStorage || 'That storage'} does not accept disk images to import. Enable "Import" content on a storage in Proxmox (Datacenter, Storage) and try again.`)
  const disk = await targets(d.pve, 'images')
  if (!disk.some(t => t.storage === i.storage && (t.node === i.node || t.shared))) errors.push(`${i.storage || 'That storage'} cannot hold VM disks on ${i.node}.`)
  if (i.access !== 'password' && !await d.vaultOpen().catch(() => false)) errors.push('The vault is locked, so a generated login cannot be kept. Sign in to unlock it.')
  if (errors.length) return { errors }
  let checksum: string | null = null
  try { checksum = checksumFromSums(await d.fetchText(img.sumsUrl), img.url.split('/').pop()!, img.algorithm) } catch { /* said below */ }
  if (!checksum) return { errors: [`Could not read ${img.name}'s checksum from ${new URL(img.sumsUrl).host}. Nothing is downloaded without one; try again in a moment.`] }
  const input: PlanInput = { kind: 'vm', node: i.node, vmid: i.vmid, name: i.name, source: String(i.vmid), cores: i.cores, memoryMb: i.memoryMb, diskGb: i.diskGb, storage: i.storage, bridge: i.bridge, ip: 'dhcp', access: 'none', start: false, ha: false }
  const p: Plan = {
    id: randomUUID(), owner, expires: now + PLAN_TTL_MS, used: false, input, warnings: [], vault: i.access === 'password' ? null : 'a new SSH key pair',
    lines: [`Download ${img.name} from ${new URL(img.url).host} (${img.algorithm} ${checksum.slice(0, 12)}…, checked by Proxmox)`, `Create VM ${i.vmid} "${i.name}" on ${i.node}: ${i.cores} cores, ${i.memoryMb} MB, ${i.diskGb} GB on ${i.storage}`, `Cloud-init user ${i.ciUser}, login ${i.access}`, `Turn it into a template (one way)`],
    steps: [{ id: 'download', label: 'Download and verify the image' }, { id: 'create', label: 'Create the VM from it' }, { id: 'template', label: 'Turn it into a template' }],
    cloud: { input: i, url: img.url, checksum, algorithm: img.algorithm, file: img.file },
  }
  PLANS.set(p.id, p)
  return { plan: p, errors: [] }
}

export async function applyCloud(d: TplDeps, id: string, owner: string, now = Date.now()): Promise<{ job: JobState; done: Promise<void> }> {
  const p = getPlan(id, owner)
  if (!p?.cloud) throw new TemplateRefusal(404, 'not_found', 'No such plan. It may have expired; plan it again.')
  if (p.used) throw new TemplateRefusal(409, 'used', 'This plan was already run.')
  if (p.expires < now) throw new TemplateRefusal(410, 'expired', 'This plan expired. Plan it again.')
  if (d.busyGuests().includes(p.cloud.input.vmid)) throw new TemplateRefusal(409, 'busy', 'Something else is working on that ID.')
  p.used = true
  const c = p.cloud
  const job: JobState = { jobId: randomUUID(), owner, title: `Cloud template ${c.input.vmid} "${c.input.name}"`, status: 'running', kind: 'vm', vmid: c.input.vmid, node: c.input.node, steps: p.steps.map(s => ({ ...s, status: 'pending' as const })), log: [], startedAt: now }
  JOBS.set(job.jobId, job)
  const done = (async () => {
    const end = d.busy(`templates-${job.jobId}`, `Building ${job.title}`, { kind: 'qemu', vmid: c.input.vmid })
    const provider = vaultProvider('vm', c.input.vmid)
    let created = false, vaultMade = false
    const step = async (sid: string, fn: () => Promise<string | void>) => {
      const s = job.steps.find(x => x.id === sid)!; s.status = 'running'; say(job, `== ${s.label}`)
      try { const o = await fn(); s.status = 'done'; if (o) say(job, o) } catch (e: any) { s.status = 'failed'; s.output = String(e?.message ?? e); say(job, `FAILED: ${s.output}`); throw e }
    }
    const i = c.input
    try {
      await d.audit('templates.cloud.start', `vm:${i.vmid}`, { by: owner, image: i.imageId, node: i.node })
      await step('download', async () => {
        const have = await d.pve.fetchStrict<any[]>(`/nodes/${enc(i.node)}/storage/${enc(i.importStorage)}/content?content=import`).catch(() => [] as any[])
        if (have.some(v => v.volid === `${i.importStorage}:import/${c.file}`)) return `${c.file} is already on ${i.importStorage}; it is used as it is.`
        const r = await downloadUrl(d.pve, i.node, i.importStorage, 'import', { url: c.url, filename: c.file, checksum: c.checksum, algorithm: c.algorithm })
        await waitTask(d.pve, i.node, r.upid, 30 * 60_000, t => { if (t.percent !== null) say(job, `downloading ${t.percent}%`) }, d.sleep)
        return 'Downloaded; Proxmox checked the checksum.'
      })
      const secrets: Record<string, string> = { user: i.ciUser, guest: `vm:${i.vmid} ${i.name}` }
      if (i.access !== 'ssh-key') secrets.root_password = generatePassword()
      if (i.access !== 'password') { if (i.publicKey) secrets.ssh_public_key = i.publicKey; else { const k = generateSshKey(`hyperprox-${i.name}`); secrets.ssh_public_key = k.publicKey; secrets.ssh_private_key = k.privateKey } }
      await d.saveSecrets('apps', provider, secrets); vaultMade = true
      say(job, `Saved apps/${provider} in the vault.`)
      await step('create', async () => {
        const params: Record<string, string | number | boolean | undefined> = {
          vmid: i.vmid, name: i.name, memory: i.memoryMb, cores: i.cores, ostype: 'l26', scsihw: 'virtio-scsi-single', agent: 'enabled=1',
          scsi0: `${i.storage}:0,import-from=${i.importStorage}:import/${c.file},discard=on`, ide2: `${i.storage}:cloudinit`, boot: 'order=scsi0',
          serial0: 'socket', vga: 'serial0', net0: `virtio,bridge=${i.bridge}`, ipconfig0: 'ip=dhcp', ciuser: i.ciUser,
          cipassword: secrets.root_password, sshkeys: secrets.ssh_public_key ? enc(secrets.ssh_public_key + '\n') : undefined, description: `Cloud-init template made by HyperProx (${job.jobId})`,
        }
        const upid = await d.pve.fetchStrict<string>(`/nodes/${enc(i.node)}/qemu`, 'POST', form(params))
        created = true
        await waitTask(d.pve, i.node, upid, 30 * 60_000, undefined, d.sleep)
        await d.pve.fetchStrict(`/nodes/${enc(i.node)}/qemu/${i.vmid}/resize`, 'PUT', form({ disk: 'scsi0', size: `${i.diskGb}G` }))
        return `VM ${i.vmid} created and its disk set to ${i.diskGb} GB.`
      })
      await step('template', async () => {
        const r = await d.pve.fetchStrict<string | null>(`/nodes/${enc(i.node)}/qemu/${i.vmid}/template`, 'POST', '')
        if (typeof r === 'string' && r.startsWith('UPID:')) await waitTask(d.pve, i.node, r, 10 * 60_000, undefined, d.sleep)
        return `VM ${i.vmid} is now a template. Deploy copies from the VM templates tab.`
      })
      job.status = 'done'; say(job, 'Done.')
      await d.audit('templates.cloud.done', `vm:${i.vmid}`, { by: owner }).catch(() => undefined)
    } catch (e: any) {
      job.status = 'failed'; job.error = String(e?.message ?? e)
      if (created) say(job, `VM ${i.vmid} was created but a later step failed. It was left in place; nothing was destroyed.`)
      else if (vaultMade) await d.deleteSecrets('apps', provider).then(() => say(job, 'The vault item made for it was removed.')).catch(() => undefined)
      await d.audit('templates.cloud.failed', `vm:${i.vmid}`, { by: owner, error: job.error.slice(0, 300) }).catch(() => undefined)
    } finally { for (const s of job.steps) if (s.status === 'pending') s.status = 'skipped'; job.endedAt = Date.now(); end() }
  })()
  return { job, done }
}
