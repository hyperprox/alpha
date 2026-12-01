// =============================================================================
//  HyperProx — the Deck on a remote server
//
//  The Deck lists every connected remote server's nodes, containers and VMs under that server's own heading. A
//  terminal there needs a login HyperProx can use on its own, so each node gets one key of its own:
//
//    * HyperProx makes an ed25519 key for that node and keeps the private half in the vault
//      (hyperprox:cluster-ssh/<id>, field deck-<node>). It is never written to disk, a log, an audit entry or an
//      answer.
//    * The public half is added to that node's root authorized_keys, as ONE line labelled hyperprox-deck:<id>:<node>,
//      using the node login HyperProx already holds for that server (the one monitoring and file copies use), or
//      a password / key given once and not kept.
//    * "Remove access" takes exactly that line out again (with the key itself, or the node login) and forgets the key.
//
//  A pane for a remote host has the id rc-<server>-node-<node>, rc-<server>-lxc-<vmid> or rc-<server>-qemu-<vmid>.
//  Guests are entered through their node (`pct enter`, `qm terminal`), so the guest need not be reachable from here.
//  This file keeps no state of its own besides a short-lived list cache.
// =============================================================================

import { getCredential, setCredential, deleteCredential, listCredentialKeys } from '../credentials'
import { auditCredentialUse } from '../audit'
import { plainReason } from '../failure'
import { pveFromEnv } from '../pve-env'
import { execOnNode, nodeCredential } from '../node-exec'
import { pinnedKey, pinSource, isConfirmedSource } from '../hostkey-pins'
import { HostKeyRefusedError, type TerminalCredential } from '../ssh-broker'
import { runInCluster } from './context'
import { ClusterRefusal, SSH_CATEGORY, clusterRow, listClusters } from './registry'

const { utils } = require('ssh2') as typeof import('ssh2')

export const DECK_MARK = 'hyperprox-deck'
const NODE_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/

/** The label on the one authorized_keys line for a node. */
export const deckTag = (clusterId: string, node: string) => `${DECK_MARK}:${clusterId}:${node}`
const field = (node: string) => `deck-${node}`.replace(/[^a-zA-Z0-9._:-]/g, '_').slice(0, 120)

// ---------------------------------------------------------------------------
//  Pane ids
// ---------------------------------------------------------------------------

export const REMOTE_TERMINAL_ID = /^rc-(c[0-9a-f]{10})-(?:node-([A-Za-z0-9][A-Za-z0-9.-]{0,62})|(lxc|qemu)-(\d{1,9}))$/

export type RemoteTarget =
  | { cluster: string; kind: 'node'; node: string }
  | { cluster: string; kind: 'lxc' | 'qemu'; vmid: number }

export function isRemoteTerminalId(raw: string): boolean { return /^rc-/.test(String(raw ?? '')) }

export function parseRemoteTerminalId(raw: string): RemoteTarget | null {
  const m = REMOTE_TERMINAL_ID.exec(String(raw ?? ''))
  if (!m) return null
  if (m[2]) return { cluster: m[1], kind: 'node', node: m[2] }
  return { cluster: m[1], kind: m[3] as 'lxc' | 'qemu', vmid: Number(m[4]) }
}

export const remoteNodeId = (cluster: string, node: string) => `rc-${cluster}-node-${node}`
export const remoteGuestId = (cluster: string, type: 'lxc' | 'qemu', vmid: number) => `rc-${cluster}-${type}-${vmid}`

/** The command a pane runs on the node for a guest: its console, entered from the node. Numbers only, from HyperProx. */
export function guestCommand(type: 'lxc' | 'qemu', vmid: number): string {
  if (!Number.isInteger(vmid) || vmid < 1) throw new Error('Not a guest id.')
  return type === 'lxc' ? `pct enter ${vmid}` : `qm terminal ${vmid}`
}

// ---------------------------------------------------------------------------
//  The key in the vault
// ---------------------------------------------------------------------------

export interface DeckKey extends TerminalCredential { createdAt?: string; createdBy?: string }

export async function deckKey(clusterId: string, node: string): Promise<DeckKey | null> {
  const raw = await getCredential(SSH_CATEGORY, clusterId, field(node))
  if (!raw) return null
  try { return JSON.parse(raw) as DeckKey } catch { throw new Error(`The saved terminal key for ${node} is not readable.`) }
}

/** The nodes of one server that have terminal access set up. */
export async function deckNodes(clusterId: string): Promise<Set<string>> {
  const rows = await listCredentialKeys(SSH_CATEGORY, clusterId)
  return new Set(rows.filter(r => r.key.startsWith('deck-')).map(r => r.key.slice('deck-'.length)))
}

// ---------------------------------------------------------------------------
//  The two scripts. Fixed text; the only values in them are a validated public key and a tag made of validated parts.
//  authorized_keys is rewritten IN PLACE (cat >), never replaced by mv: on a clustered node it is a link into the
//  shared cluster folder, and replacing the link would break it.
// ---------------------------------------------------------------------------

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

const FILTER = (tag: string) => [
  'umask 077', 'mkdir -p /root/.ssh', 'touch /root/.ssh/authorized_keys',
  `awk -v t=${q(tag)} '$NF != t' /root/.ssh/authorized_keys > /root/.ssh/.hpx-deck-tmp`,
]
const FINISH = (tag: string) => [
  'cat /root/.ssh/.hpx-deck-tmp > /root/.ssh/authorized_keys', 'rm -f /root/.ssh/.hpx-deck-tmp',
  `echo "DECK-COUNT $(awk -v t=${q(tag)} '$NF == t' /root/.ssh/authorized_keys | wc -l)"`,
]

export function installScript(tag: string, publicKey: string): string {
  const pk = publicKey.trim().split(/\s+/).slice(0, 2).join(' ')
  if (!/^ssh-ed25519 [A-Za-z0-9+/=]+$/.test(pk)) throw new Error('Not an ed25519 public key.')
  if (!/^hyperprox-deck:c[0-9a-f]{10}:[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/.test(tag)) throw new Error('Not a deck label.')
  return ['set -e', ...FILTER(tag), `printf '%s\\n' ${q(`${pk} ${tag}`)} >> /root/.ssh/.hpx-deck-tmp`, ...FINISH(tag)].join('\n') + '\n'
}

export function removeScript(tag: string): string {
  if (!/^hyperprox-deck:c[0-9a-f]{10}:[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/.test(tag)) throw new Error('Not a deck label.')
  return ['set -e', ...FILTER(tag), ...FINISH(tag)].join('\n') + '\n'
}

/** What to run by hand on the server when HyperProx cannot reach it to take its key out. */
export function manualRemoveCommand(tag: string): string {
  return `grep -v ' ${tag}$' /root/.ssh/authorized_keys > /tmp/ak.hpx && cat /tmp/ak.hpx > /root/.ssh/authorized_keys && rm /tmp/ak.hpx`
}

// ---------------------------------------------------------------------------
//  Setup and removal
// ---------------------------------------------------------------------------

export interface DeckDeps {
  /** Run a script on a node as a login (the saved node login, or one given once). */
  run(clusterId: string, node: string, cred: TerminalCredential, script: string): Promise<{ code: number; output: string }>
  nodeLogin(clusterId: string, node: string): Promise<TerminalCredential | null>
  getKey(clusterId: string, node: string): Promise<DeckKey | null>
  saveKey(clusterId: string, node: string, key: DeckKey): Promise<void>
  deleteKey(clusterId: string, node: string): Promise<void>
  audit(action: string, resource: string, details: Record<string, unknown>): Promise<void>
}

function sshAddress(clusterId: string, node: string): string {
  const row = clusterRow(clusterId)
  if (!row || row.kind !== 'remote') throw new ClusterRefusal('No such remote server.', 'not-found')
  if (!NODE_RE.test(node)) throw new ClusterRefusal('That is not a node name.')
  const a = row.nodeAddresses[node]
  if (!a) throw new ClusterRefusal(`No address is saved for ${node}. Add it first (Edit server, Nodes).`)
  return a
}

export const liveDeckDeps: DeckDeps = {
  run: (clusterId, node, cred, script) => runInCluster(clusterId, () => execOnNode({
    host: sshAddress(clusterId, node), cred, command: 'bash -s', input: script, requirePin: true, timeoutMs: 30_000 })),
  nodeLogin: (clusterId, node) => runInCluster(clusterId, () => nodeCredential(node)),
  getKey: deckKey,
  saveKey: (clusterId, node, key) => setCredential(SSH_CATEGORY, clusterId, field(node), JSON.stringify(key), true),
  deleteKey: (clusterId, node) => deleteCredential(SSH_CATEGORY, clusterId, field(node)),
  audit: (action, resource, details) => auditCredentialUse(action, resource, details),
}

const wordsFor = (e: any): string => {
  const m = String(e?.message ?? e)
  if (/authentication/i.test(m)) return 'That login was refused.'
  if (/pinned host key|not verified or confirmed|has changed/i.test(m)) return m
  if (e?.name === 'VaultLockedError') return 'HyperProx is locked. Sign in to unlock it, then try again.'
  return plainReason(e, 'That server')
}

function once(login: any): TerminalCredential | null {
  if (!login || typeof login !== 'object') return null
  const username = String(login.username ?? 'root').trim()
  if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(username)) throw new ClusterRefusal('That is not a user name.')
  if (login.privateKey) return { username, port: 22, privateKey: String(login.privateKey), ...(login.passphrase ? { passphrase: String(login.passphrase) } : {}) } as TerminalCredential
  if (login.password) return { username, port: 22, password: String(login.password) } as TerminalCredential
  return null
}

/**
 * Give HyperProx a terminal login to one node of a remote server. The key is added to root's authorized_keys as one
 * labelled line, proven by signing in with it, and only then kept in the vault. If any step fails the line is
 * taken out again and nothing is kept.
 */
export async function setupDeckAccess(o: { cluster: string; node: string; by: string; login?: unknown }, deps: DeckDeps = liveDeckDeps): Promise<{ node: string; label: string; words: string }> {
  const row = clusterRow(o.cluster)
  if (!row || row.kind !== 'remote') throw new ClusterRefusal('No such remote server.', 'not-found')
  sshAddress(o.cluster, o.node)
  const given = once(o.login)
  const cred = given ?? await deps.nodeLogin(o.cluster, o.node)
  if (!cred) throw new ClusterRefusal(`HyperProx has no login for ${o.node} yet. Enter the root password (or a key) here once, or add a node login under Edit server, Nodes and logins.`)
  if (cred.username !== 'root') throw new ClusterRefusal('The key goes into root\'s authorized_keys, so the login used to add it has to be root.')

  const tag = deckTag(o.cluster, o.node)
  const kp = utils.generateKeyPairSync('ed25519', { comment: tag })
  const script = installScript(tag, kp.public)

  const undo = () => deps.run(o.cluster, o.node, cred, removeScript(tag)).catch(() => undefined)
  try {
    const r = await deps.run(o.cluster, o.node, cred, script)
    if (r.code !== 0 || !/^DECK-COUNT 1\s*$/m.test(r.output)) throw new ClusterRefusal(`Adding the key on ${o.node} did not work. Nothing was kept.`)
    // Prove it: sign in with the new key itself.
    const key: DeckKey = { username: 'root', port: 22, privateKey: kp.private, createdAt: new Date().toISOString(), createdBy: o.by }
    const t = await deps.run(o.cluster, o.node, key, 'hostname\n')
    if (t.code !== 0) throw new ClusterRefusal(`The new key was added on ${o.node} but did not sign in. It has been taken out again.`)
    await deps.saveKey(o.cluster, o.node, key)
  } catch (e) {
    await undo()
    if (e instanceof ClusterRefusal) throw e
    throw new ClusterRefusal(`${wordsFor(e)} Nothing was kept.`)
  }
  await deps.audit('cluster.deck_access.setup', `cluster:${o.cluster}`, { by: o.by, node: o.node, server: row.name, label: tag, loginSource: given ? 'given once' : 'saved node login' })
  return { node: o.node, label: tag, words: `HyperProx can open terminals on ${o.node}. Its key is one line in root's authorized_keys on that server, labelled ${tag}.` }
}

/**
 * Take the key out of one node and forget it. The key signs the removal itself when it can, otherwise the node login
 * does. If neither reaches the server, nothing is forgotten (so the key is not lost track of) unless `forgetLocal`.
 */
export async function removeDeckAccess(o: { cluster: string; node: string; by: string; forgetLocal?: boolean }, deps: DeckDeps = liveDeckDeps): Promise<{ node: string; removedOnServer: boolean; manual?: string }> {
  const row = clusterRow(o.cluster)
  if (!row || row.kind !== 'remote') throw new ClusterRefusal('No such remote server.', 'not-found')
  sshAddress(o.cluster, o.node)
  const key = await deps.getKey(o.cluster, o.node)
  if (!key) throw new ClusterRefusal(`There is no terminal access set up for ${o.node}.`, 'not-found')
  const tag = deckTag(o.cluster, o.node)
  const script = removeScript(tag)
  const tries: Array<() => Promise<TerminalCredential | null>> = [async () => key, () => deps.nodeLogin(o.cluster, o.node).catch(() => null)]
  let removed = false
  for (const get of tries) {
    try {
      const cred = await get()
      if (!cred) continue
      const r = await deps.run(o.cluster, o.node, cred, script)
      if (r.code === 0 && /^DECK-COUNT 0\s*$/m.test(r.output)) { removed = true; break }
    } catch { /* try the next way in */ }
  }
  if (!removed && !o.forgetLocal) {
    throw new ClusterRefusal(`HyperProx could not reach ${o.node} to take its key out, so it kept the key. Try again when the server answers, or press Forget anyway and remove the line by hand: ${manualRemoveCommand(tag)}`)
  }
  await deps.deleteKey(o.cluster, o.node)
  await deps.audit('cluster.deck_access.remove', `cluster:${o.cluster}`, { by: o.by, node: o.node, server: row.name, label: tag, removedOnServer: removed })
  return { node: o.node, removedOnServer: removed, ...(removed ? {} : { manual: manualRemoveCommand(tag) }) }
}

/** Before a server is removed from HyperProx: take every terminal key out of its nodes (best effort). */
export async function forgetDeckAccess(cluster: string, deps: DeckDeps = liveDeckDeps): Promise<{ removed: string[]; manual: Array<{ where: string; command: string }> }> {
  const removed: string[] = [], manual: Array<{ where: string; command: string }> = []
  const row = clusterRow(cluster)
  for (const node of await deckNodes(cluster).catch(() => new Set<string>())) {
    try { await removeDeckAccess({ cluster, node, by: 'removing the server' }, deps); removed.push(node) }
    catch { manual.push({ where: `${row?.name ?? cluster} / ${node}`, command: manualRemoveCommand(deckTag(cluster, node)) }) }
  }
  return { removed, manual }
}

// ---------------------------------------------------------------------------
//  What the Deck lists
// ---------------------------------------------------------------------------

export interface RemoteDeckHost {
  id: string; name: string; vmid: number; node: string
  type: 'node' | 'lxc' | 'qemu'; status: string
  /** Terminal access for this host's node is set up. */
  access: boolean
  hint?: string
}
export interface RemoteDeckCluster {
  id: string; name: string
  reachable: boolean
  /** Why not, in words (never the raw error). */
  reason?: string
  nodes: Array<{ node: string; status: string; access: boolean }>
  hosts: RemoteDeckHost[]
}

export interface ListDeps {
  resources(clusterId: string): Promise<any[]>
  accessNodes(clusterId: string): Promise<Set<string>>
}
export const liveListDeps: ListDeps = {
  resources: (id) => runInCluster(id, () => pveFromEnv().getClusterResources()) as Promise<any[]>,
  accessNodes: deckNodes,
}

async function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout | undefined
  try { return await Promise.race([p, new Promise<T>((_, rej) => { t = setTimeout(() => rej(Object.assign(new Error(`${what} did not answer within ${Math.round(ms / 1000)} seconds`), { code: 'ETIMEDOUT' })), ms) })]) }
  finally { if (t) clearTimeout(t) }
}

const cache = new Map<string, { at: number; key: string; value: RemoteDeckCluster }>()
const TTL_MS = 15_000
export function forgetDeckList(clusterId?: string): void { if (clusterId) cache.delete(clusterId); else cache.clear() }

/** One remote server as the Deck shows it. Never throws: a server that cannot be read is listed as unreachable. */
export async function remoteDeckCluster(c: { id: string; name: string }, deps: ListDeps = liveListDeps, now = Date.now()): Promise<RemoteDeckCluster> {
  const row = clusterRow(c.id)
  const key = `${row?.address}:${row?.port}:${row?.name}`
  const hit = cache.get(c.id)
  if (hit && hit.key === key && now - hit.at < TTL_MS) return hit.value
  let value: RemoteDeckCluster
  try {
    const [res, access] = await Promise.all([within(deps.resources(c.id), 8000, c.name), deps.accessNodes(c.id)])
    const nodes = (res ?? []).filter(r => r?.type === 'node' && NODE_RE.test(String(r.node ?? ''))).map(r => ({ node: String(r.node), status: String(r.status ?? 'unknown'), access: access.has(String(r.node)) }))
    const has = new Set(nodes.map(n => n.node))
    const hosts: RemoteDeckHost[] = nodes.map(n => ({ id: remoteNodeId(c.id, n.node), name: n.node, vmid: 0, node: n.node, type: 'node', status: n.status === 'online' ? 'running' : n.status, access: n.access, hint: 'The server itself (root shell)' }))
    const guests = (res ?? []).filter(r => (r?.type === 'lxc' || r?.type === 'qemu') && !r.template && has.has(String(r.node)) && Number.isInteger(Number(r.vmid)))
    for (const g of guests.sort((a, b) => Number(a.vmid) - Number(b.vmid))) {
      hosts.push({
        id: remoteGuestId(c.id, g.type, Number(g.vmid)), name: g.name ?? String(g.vmid), vmid: Number(g.vmid), node: String(g.node), type: g.type, status: String(g.status ?? 'unknown'),
        access: access.has(String(g.node)),
        ...(g.type === 'qemu' ? { hint: 'Opens the VM\'s serial console, which the VM has to be set up for' } : {}),
      })
    }
    value = { id: c.id, name: c.name, reachable: true, nodes, hosts }
  } catch (e: any) {
    value = { id: c.id, name: c.name, reachable: false, reason: e?.code === 'ETIMEDOUT' ? `${c.name} did not answer.` : wordsFor(e), nodes: [], hosts: [] }
  }
  cache.set(c.id, { at: now, key, value })
  return value
}

/** Every connected remote server, read side by side with a time limit each, so one that is down never holds up the rest. */
export async function remoteDeckClusters(deps: ListDeps = liveListDeps): Promise<RemoteDeckCluster[]> {
  const remotes = listClusters().filter(c => c.kind === 'remote')
  for (const id of [...cache.keys()]) if (!remotes.some(r => r.id === id)) cache.delete(id)
  return Promise.all(remotes.map(r => remoteDeckCluster(r, deps)))
}

// ---------------------------------------------------------------------------
//  Opening a pane
// ---------------------------------------------------------------------------

export interface RemoteConnect {
  clusterId: string; clusterName: string; node: string; host: string; port: number
  cred: DeckKey
  /** Set for a guest: the command to run on the node. Absent for the node's own shell. */
  command?: string
  label: string
  strictPin: (fingerprint: string) => Promise<void>
}

/** A pane id's login, address and pin rule. Throws ClusterRefusal in words when it cannot be opened. */
export async function resolveRemoteConnect(id: string, deps: { key: typeof deckKey; resources: ListDeps['resources'] } = { key: deckKey, resources: liveListDeps.resources }): Promise<RemoteConnect> {
  const t = parseRemoteTerminalId(id)
  if (!t) throw new ClusterRefusal('That is not a host in the Deck.')
  const row = clusterRow(t.cluster)
  if (!row || row.kind !== 'remote') throw new ClusterRefusal('That server is no longer connected to HyperProx.', 'not-found')
  let node: string, label: string, command: string | undefined
  if (t.kind === 'node') { node = t.node; label = t.node }
  else {
    let res: any[]
    try { res = await within(deps.resources(row.id), 8000, row.name) }
    catch (e: any) { throw new ClusterRefusal(e?.code === 'ETIMEDOUT' ? `${row.name} did not answer.` : wordsFor(e)) }
    const g = res.find(r => r?.type === t.kind && Number(r?.vmid) === t.vmid)
    if (!g || !NODE_RE.test(String(g.node ?? ''))) throw new ClusterRefusal(`There is no ${t.kind === 'lxc' ? 'container' : 'VM'} ${t.vmid} on ${row.name}.`, 'not-found')
    node = String(g.node); label = String(g.name ?? t.vmid); command = guestCommand(t.kind, t.vmid)
  }
  const host = sshAddress(row.id, node)
  const cred = await deps.key(row.id, node)
  if (!cred) throw new ClusterRefusal(`Terminal access is not set up for ${node} on ${row.name}. An admin can set it up from the Deck.`, 'not-found')
  const strictPin = (fingerprint: string) => runInCluster(row.id, async () => {
    const [pin, src] = await Promise.all([pinnedKey(host, 22), pinSource(host, 22)])
    if (!pin) throw new HostKeyRefusedError(`${node}'s host key has not been verified yet, so HyperProx will not send it a login. An admin can press Verify keys on the server's Edit page.`)
    if (!isConfirmedSource(src)) throw new HostKeyRefusedError(`${node}'s host key is pinned but not verified or confirmed yet. An admin can press Verify keys on the server's Edit page.`)
    if (pin !== fingerprint) throw new HostKeyRefusedError(`${node}'s host key has changed since it was verified, so HyperProx refused to connect. An admin can check it on the server's Edit page.`)
  })
  return { clusterId: row.id, clusterName: row.name, node, host, port: 22, cred, ...(command ? { command } : {}), label, strictPin }
}
