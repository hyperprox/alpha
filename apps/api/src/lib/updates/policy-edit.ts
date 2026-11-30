// =============================================================================
//  HyperProx — Updates: the Policy editor's write path
//
//  The policy file (config/updates.yaml) stays the one source of truth. The editor changes it through the `yaml`
//  Document API, which keeps the comments and layout a person wrote, then:
//    - re-reads the file and refuses a stale edit (the page sends the etag it was shown),
//    - validates the whole result with the same parser the runner uses, so nothing the loader would reject is written,
//    - copies the old file to <file>.bak-<time> (0600), writes the new one to a temp file and renames it into place,
//    - records who changed what and when beside it (<file>.edited.json).
//  Removing a hold or the kernel pin on a protected node, or giving it dist-upgrade, needs that node's name typed.
// =============================================================================

import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { parseDocument, isMap, isSeq, isScalar, YAMLMap, YAMLSeq, Scalar, type Document } from 'yaml'
import { parsePolicy, policyPath, nodePolicy, type Policy } from './policy'

export type PolicyOp =
  | { kind: 'guest'; vmid: number; include?: boolean; note?: string | null; updateWhileStopped?: boolean; neverStart?: boolean; docker?: 'none' | 'auto' | 'manual'; composeDirs?: string[] }
  | { kind: 'node'; node: string; upgrade?: 'upgrade' | 'dist-upgrade'; addHold?: string; removeHold?: string; requirePin?: string | null; protected?: boolean }
  | { kind: 'warnings'; accepted: string[] }
  | { kind: 'schedule'; enabled?: boolean; cron?: string; windowHours?: number }

export class PolicyEditError extends Error {
  constructor(message: string, readonly code: 'invalid' | 'stale' | 'typed' | 'unreadable' = 'invalid') { super(message) }
}

export interface EditMeta { by: string; at: string; summary: string }

export interface PolicyEditorView {
  path: string
  etag: string
  guests: { vmid: number; excluded: boolean; note?: string; updateWhileStopped: boolean; neverStart: boolean }[]
  nodes: { node: string; upgrade: 'upgrade' | 'dist-upgrade'; reboot: 'auto' | 'manual'; requireHolds: string[]; requirePin?: string; protected: boolean; explicit: boolean }[]
  acceptedWarnings: string[]
  schedule: { enabled: boolean; cron: string; windowHours: number }
  edited: EditMeta | null
  history: EditMeta[]
}

const sha = (t: string) => createHash('sha256').update(t).digest('hex')
const metaPath = (file: string) => `${file}.edited.json`
const NODE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/
const PKG = /^[a-z0-9][a-z0-9+.:~-]{0,100}$/
const CODE = /^[A-Z0-9_]+$/

export function isProtectedNode(p: Policy, node: string): boolean {
  const own = p.nodes[node] ?? {}
  return own.protected === true || Boolean(own.requirePin) || Boolean(own.requireHolds?.length)
}

function readMeta(file: string): { last: EditMeta | null; history: EditMeta[] } {
  try {
    const j = JSON.parse(fs.readFileSync(metaPath(file), 'utf8'))
    const history: EditMeta[] = Array.isArray(j.history) ? j.history : []
    return { last: history[0] ?? null, history }
  } catch { return { last: null, history: [] } }
}

/** What the editor shows, from the file text as it stands. Throws PolicyEditError when the file cannot be read or loaded. */
export function editorView(file = policyPath()): PolicyEditorView {
  let text: string
  try { text = fs.readFileSync(file, 'utf8') } catch (e: any) { throw new PolicyEditError(`Cannot read the policy file: ${e.message}`, 'unreadable') }
  let p: Policy
  try { p = parsePolicy(text) } catch (e: any) { throw new PolicyEditError(`The policy file does not load, so it cannot be edited here: ${e.message}`, 'unreadable') }
  const ids = new Set<number>([...p.exclude, ...Object.keys(p.guests).map(Number)])
  const guests = [...ids].sort((a, b) => a - b).map(vmid => {
    const g = p.guests[String(vmid)] ?? {}
    const never = Boolean(g.neverStart)
    return { vmid, excluded: p.exclude.includes(vmid), ...(g.note ? { note: g.note } : {}), updateWhileStopped: Boolean(g.updateWhileStopped) && !never, neverStart: never }
  })
  const nodes = Object.keys(p.nodes).sort().map(node => {
    const n = nodePolicy(p, node)
    return { node, upgrade: n.upgrade, reboot: n.reboot, requireHolds: n.requireHolds, ...(n.requirePin ? { requirePin: n.requirePin } : {}), protected: isProtectedNode(p, node), explicit: true }
  })
  const m = readMeta(file)
  return {
    path: file, etag: sha(text), guests, nodes, acceptedWarnings: p.acceptedWarnings,
    schedule: { enabled: p.schedule.enabled, cron: p.schedule.cron, windowHours: p.schedule.windowHours },
    edited: m.last, history: m.history.slice(0, 10),
  }
}

// --- Document helpers -----------------------------------------------------------------------------------------------

function mapAt(doc: Document, keys: string[], create: boolean): YAMLMap | null {
  let cur: any = doc.contents
  if (!isMap(cur)) { if (!create) return null; doc.contents = doc.createNode({}) as any; cur = doc.contents }
  for (const k of keys) {
    let next = cur.get(k, true)
    if (!isMap(next)) {
      if (!create) return null
      cur.set(k, doc.createNode({}))
      next = cur.get(k, true)
    }
    cur = next
  }
  return cur as YAMLMap
}

/** The pair whose key reads as `key`, whether it was written 205, "205" or '205'. */
function pairOf(map: YAMLMap, key: string) {
  return map.items.find(it => String(isScalar(it.key) ? it.key.value : it.key) === key)
}

function setKey(map: YAMLMap, key: string, value: unknown, doc: Document) {
  const pr = pairOf(map, key)
  if (pr) pr.value = doc.createNode(value) as any
  else map.set(new Scalar(key), doc.createNode(value))
}

function delKey(map: YAMLMap, key: string) {
  const i = map.items.findIndex(it => String(isScalar(it.key) ? it.key.value : it.key) === key)
  if (i >= 0) map.items.splice(i, 1)
}

function seqValues(seq: unknown): unknown[] {
  return isSeq(seq) ? seq.items.map(i => (isScalar(i) ? i.value : i)) : []
}

function guestSection(doc: Document, vmid: number) {
  const guests = mapAt(doc, ['guests'], true)!
  const pr = pairOf(guests, String(vmid))
  let m = pr && isMap(pr.value) ? pr.value : null
  if (!m) { setKey(guests, String(vmid), {}, doc); m = pairOf(guests, String(vmid))!.value as YAMLMap }
  return { guests, m }
}

// --- The edits -------------------------------------------------------------------------------------------------------

/** What a typed confirmation is needed for, in words, or null. */
export function typedNeeded(before: Policy, op: PolicyOp): { word: string; why: string } | null {
  if (op.kind !== 'node' || !isProtectedNode(before, op.node)) return null
  const cur = nodePolicy(before, op.node)
  if (op.removeHold && cur.requireHolds.includes(op.removeHold)) return { word: op.node, why: `Removing the hold on ${op.removeHold} lets an update move ${op.node}'s kernel packages, which can break its GPU driver.` }
  if (op.requirePin === null && cur.requirePin) return { word: op.node, why: `Removing the kernel pin (${cur.requirePin}) lets ${op.node} boot a different kernel, which can break its GPU driver.` }
  if (typeof op.requirePin === 'string' && cur.requirePin && op.requirePin !== cur.requirePin) return { word: op.node, why: `Changing the required kernel pin on ${op.node} from ${cur.requirePin}.` }
  if (op.protected === false) return { word: op.node, why: `Turning off "protected" on ${op.node} removes the warnings that guard its holds and pin.` }
  if (op.upgrade === 'dist-upgrade' && cur.upgrade !== 'dist-upgrade') return { word: op.node, why: `Giving ${op.node} dist-upgrade can add or remove packages, including kernel packages.` }
  return null
}

function summarise(op: PolicyOp): string {
  switch (op.kind) {
    case 'guest': {
      const bits: string[] = []
      if (op.include !== undefined) bits.push(op.include ? 'included' : 'excluded')
      if (op.updateWhileStopped !== undefined) bits.push(`update while stopped ${op.updateWhileStopped ? 'on' : 'off'}`)
      if (op.neverStart !== undefined) bits.push(`never start ${op.neverStart ? 'on' : 'off'}`)
      if (op.note !== undefined) bits.push('note changed')
      return `guest ${op.vmid}: ${bits.join(', ') || 'no change'}`
    }
    case 'node': {
      const bits: string[] = []
      if (op.upgrade) bits.push(`upgrade ${op.upgrade}`)
      if (op.addHold) bits.push(`hold ${op.addHold} added`)
      if (op.removeHold) bits.push(`hold ${op.removeHold} removed`)
      if (op.requirePin !== undefined) bits.push(op.requirePin === null ? 'kernel pin requirement removed' : `kernel pin ${op.requirePin}`)
      if (op.protected !== undefined) bits.push(`protected ${op.protected ? 'on' : 'off'}`)
      return `node ${op.node}: ${bits.join(', ') || 'no change'}`
    }
    case 'warnings': return `accepted health warnings: ${op.accepted.join(', ') || 'none'}`
    case 'schedule': return 'schedule changed'
  }
}

/** Validate the shape of an op from a request body. Throws PolicyEditError. */
export function checkOp(raw: any): PolicyOp {
  const bad = (m: string): never => { throw new PolicyEditError(m) }
  if (!raw || typeof raw !== 'object') return bad('Nothing to change.')
  const bool = (v: unknown, name: string) => { if (v !== undefined && typeof v !== 'boolean') bad(`${name} is true or false`) }
  if (raw.kind === 'guest') {
    if (!Number.isInteger(raw.vmid) || raw.vmid < 100) bad('vmid must be a guest id')
    bool(raw.include, 'include'); bool(raw.updateWhileStopped, 'updateWhileStopped'); bool(raw.neverStart, 'neverStart')
    if (raw.note !== undefined && raw.note !== null && (typeof raw.note !== 'string' || raw.note.length > 300)) bad('The note is at most 300 characters')
    if (raw.docker !== undefined && !['none', 'auto', 'manual'].includes(raw.docker)) bad('docker is none, auto or manual')
    if (raw.composeDirs !== undefined && (!Array.isArray(raw.composeDirs) || raw.composeDirs.length > 20 || !raw.composeDirs.every((x: unknown) => typeof x === 'string' && /^\/[A-Za-z0-9._/-]{1,200}$/.test(x) && !x.includes('..')))) bad('composeDirs is a list of absolute folders')
    return { kind: 'guest', vmid: raw.vmid, include: raw.include, note: raw.note, updateWhileStopped: raw.updateWhileStopped, neverStart: raw.neverStart, docker: raw.docker, composeDirs: raw.composeDirs }
  }
  if (raw.kind === 'node') {
    if (typeof raw.node !== 'string' || !NODE_NAME.test(raw.node)) bad('node must be a node name')
    if (raw.node === 'default') bad('Edit a named node; the default is not editable here')
    if (raw.upgrade !== undefined && raw.upgrade !== 'upgrade' && raw.upgrade !== 'dist-upgrade') bad('upgrade is upgrade or dist-upgrade')
    for (const k of ['addHold', 'removeHold']) if (raw[k] !== undefined && (typeof raw[k] !== 'string' || !PKG.test(raw[k]))) bad(`${k} must be a package name`)
    if (raw.requirePin !== undefined && raw.requirePin !== null && (typeof raw.requirePin !== 'string' || !/^[A-Za-z0-9._+~-]{1,80}$/.test(raw.requirePin))) bad('requirePin must be a kernel version such as 6.8.12-1-pve')
    bool(raw.protected, 'protected')
    return { kind: 'node', node: raw.node, upgrade: raw.upgrade, addHold: raw.addHold, removeHold: raw.removeHold, requirePin: raw.requirePin, protected: raw.protected }
  }
  if (raw.kind === 'warnings') {
    if (!Array.isArray(raw.accepted) || raw.accepted.length > 50 || !raw.accepted.every((c: unknown) => typeof c === 'string' && CODE.test(c))) bad('accepted is a list of Ceph health codes')
    return { kind: 'warnings', accepted: [...new Set<string>(raw.accepted)] }
  }
  if (raw.kind === 'schedule') {
    bool(raw.enabled, 'enabled')
    if (raw.cron !== undefined && (typeof raw.cron !== 'string' || raw.cron.length > 100)) bad('cron is a five-field cron line')
    if (raw.windowHours !== undefined && (typeof raw.windowHours !== 'number' || !(raw.windowHours > 0 && raw.windowHours <= 48))) bad('windowHours is between 1 and 48')
    return { kind: 'schedule', enabled: raw.enabled, cron: raw.cron, windowHours: raw.windowHours }
  }
  return bad('Unknown change.')
}

/** Apply one op to the document. Pure apart from the document. */
export function applyOp(doc: Document, op: PolicyOp): void {
  if (op.kind === 'guest') {
    if (op.include !== undefined) {
      const guests = mapAt(doc, ['guests'], true)!
      let ex = pairOf(guests, 'exclude')?.value
      if (!isSeq(ex)) { setKey(guests, 'exclude', [], doc); ex = pairOf(guests, 'exclude')!.value }
      const seq = ex as YAMLSeq
      const at = seq.items.findIndex(i => Number(isScalar(i) ? i.value : i) === op.vmid)
      if (op.include && at >= 0) seq.items.splice(at, 1)
      if (!op.include && at < 0) seq.items.push(doc.createNode(op.vmid) as any)
    }
    if (op.updateWhileStopped !== undefined || op.neverStart !== undefined || op.note !== undefined || op.docker !== undefined || op.composeDirs !== undefined) {
      const { m } = guestSection(doc, op.vmid)
      if (op.neverStart !== undefined) { if (op.neverStart) setKey(m, 'never_start', true, doc); else delKey(m, 'never_start') }
      if (op.updateWhileStopped !== undefined) { if (op.updateWhileStopped) setKey(m, 'update_while_stopped', true, doc); else delKey(m, 'update_while_stopped') }
      if (op.note !== undefined) { if (op.note) setKey(m, 'note', op.note, doc); else delKey(m, 'note') }
      if (op.docker !== undefined) setKey(m, 'docker', op.docker, doc)
      if (op.composeDirs !== undefined) setKey(m, 'compose_dirs', op.composeDirs, doc)
      // Never start wins: an update-while-stopped switch left on beside it would be a lie.
      if (op.neverStart) delKey(m, 'update_while_stopped')
      if (!m.items.length) delKey(mapAt(doc, ['guests'], false)!, String(op.vmid))
    }
    return
  }
  if (op.kind === 'node') {
    const nodes = mapAt(doc, ['nodes'], true)!
    let pr = pairOf(nodes, op.node)
    if (!pr || !isMap(pr.value)) { setKey(nodes, op.node, {}, doc); pr = pairOf(nodes, op.node)! }
    const m = pr.value as YAMLMap
    if (op.upgrade) setKey(m, 'upgrade', op.upgrade, doc)
    if (op.addHold || op.removeHold) {
      const cur = seqValues(pairOf(m, 'require_holds')?.value).map(String)
      let next = cur
      if (op.addHold && !cur.includes(op.addHold)) next = [...next, op.addHold]
      if (op.removeHold) next = next.filter(h => h !== op.removeHold)
      if (next.length) {
        const ex = pairOf(m, 'require_holds')?.value
        if (isSeq(ex)) {
          for (let i = ex.items.length - 1; i >= 0; i--) if (!next.includes(String(isScalar(ex.items[i]) ? (ex.items[i] as Scalar).value : ex.items[i]))) ex.items.splice(i, 1)
          for (const h of next) if (!cur.includes(h)) ex.items.push(doc.createNode(h) as any)
        } else setKey(m, 'require_holds', next, doc)
      } else delKey(m, 'require_holds')
    }
    if (op.requirePin !== undefined) { if (op.requirePin === null) delKey(m, 'require_pin'); else setKey(m, 'require_pin', op.requirePin, doc) }
    if (op.protected !== undefined) { if (op.protected) setKey(m, 'protected', true, doc); else delKey(m, 'protected') }
    return
  }
  if (op.kind === 'warnings') {
    const ceph = mapAt(doc, ['ceph'], true)!
    setKey(ceph, 'accepted_warnings', op.accepted, doc)
    return
  }
  if (op.kind === 'schedule') {
    const s = mapAt(doc, ['schedule'], true)!
    if (op.enabled !== undefined) setKey(s, 'enabled', op.enabled, doc)
    if (op.cron !== undefined) setKey(s, 'cron', op.cron, doc)
    if (op.windowHours !== undefined) setKey(s, 'window_hours', op.windowHours, doc)
  }
}

/** The refusals an edit would meet before anything is written (stale file, typed confirmation), so the page can ask first. */
export function precheck(args: { op: PolicyOp; etag: string; typed?: string; file?: string }): void {
  const file = args.file ?? policyPath()
  let text: string
  try { text = fs.readFileSync(file, 'utf8') } catch (e: any) { throw new PolicyEditError(`Cannot read the policy file: ${e.message}`, 'unreadable') }
  if (sha(text) !== args.etag) throw new PolicyEditError('The policy file changed since you opened it. Reload the editor and try again.', 'stale')
  let before: Policy
  try { before = parsePolicy(text) } catch (e: any) { throw new PolicyEditError(`The policy file does not load, so it cannot be edited here: ${e.message}`, 'unreadable') }
  const need = typedNeeded(before, args.op)
  if (need && args.typed !== need.word) throw new PolicyEditError(`${need.why} Type ${need.word} to confirm.`, 'typed')
}

// One writer at a time within this process.
let chain: Promise<unknown> = Promise.resolve()
const BACKUPS_KEPT = 20

export interface EditResult { view: PolicyEditorView; before: unknown; after: unknown; summary: string; backup: string }

/**
 * Apply an edit to the policy file. `etag` is what the page was showing; `typed` is what the person typed for a
 * protected change. `audit` runs after the new file is validated and before anything is written: when it throws
 * (the audit trail is down), nothing is written.
 */
export function editPolicy(args: {
  op: PolicyOp; etag: string; typed?: string; by: string; file?: string; now?: () => Date
  audit?: (info: { summary: string; before: unknown; after: unknown }) => Promise<void>
}): Promise<EditResult> {
  const run = async (): Promise<EditResult> => {
    const file = args.file ?? policyPath()
    let text: string
    try { text = fs.readFileSync(file, 'utf8') } catch (e: any) { throw new PolicyEditError(`Cannot read the policy file: ${e.message}`, 'unreadable') }
    if (sha(text) !== args.etag) throw new PolicyEditError('The policy file changed since you opened it. Reload the editor and try again.', 'stale')
    let before: Policy
    try { before = parsePolicy(text) } catch (e: any) { throw new PolicyEditError(`The policy file does not load, so it cannot be edited here: ${e.message}`, 'unreadable') }
    const need = typedNeeded(before, args.op)
    if (need && args.typed !== need.word) throw new PolicyEditError(`${need.why} Type ${need.word} to confirm.`, 'typed')
    const doc = parseDocument(text)
    if (doc.errors.length) throw new PolicyEditError(`The policy file does not parse: ${doc.errors[0].message}`, 'unreadable')
    applyOp(doc, args.op)
    const out = doc.toString()
    let after: Policy
    try { after = parsePolicy(out) } catch (e: any) { throw new PolicyEditError(`That change would make the policy invalid: ${e.message}`) }
    const summary = summarise(args.op)
    const brief = (p: Policy) => ({ exclude: p.exclude, guests: p.guests, nodes: p.nodes, acceptedWarnings: p.acceptedWarnings, schedule: p.schedule })
    const b = brief(before), a = brief(after)
    if (out === text) throw new PolicyEditError('Nothing to change: the policy already says that.')
    await args.audit?.({ summary, before: b, after: a })

    const now = (args.now ?? (() => new Date()))()
    const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-')
    const backup = `${file}.bak-${stamp}`
    fs.writeFileSync(backup, text, { mode: 0o600 })
    const tmp = `${file}.tmp-${process.pid}`
    const fd = fs.openSync(tmp, 'w', 0o600)
    try { fs.writeFileSync(fd, out); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    fs.renameSync(tmp, file)

    const m = readMeta(file)
    const entry: EditMeta = { by: args.by, at: now.toISOString(), summary }
    try { fs.writeFileSync(metaPath(file), JSON.stringify({ history: [entry, ...m.history].slice(0, 50) }, null, 2), { mode: 0o600 }) } catch { /* the edit itself is done */ }
    try {
      const dir = path.dirname(file), base = path.basename(file)
      const olds = fs.readdirSync(dir).filter(f => f.startsWith(`${base}.bak-`)).sort()
      for (const f of olds.slice(0, Math.max(0, olds.length - BACKUPS_KEPT))) fs.unlinkSync(path.join(dir, f))
    } catch { /* pruning is best effort */ }
    return { view: editorView(file), before: b, after: a, summary, backup }
  }
  const p = chain.then(run, run)
  chain = p.catch(() => undefined)
  return p
}
