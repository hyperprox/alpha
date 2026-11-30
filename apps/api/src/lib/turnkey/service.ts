// =============================================================================
//  HyperProx — TurnKey appliances: reading and fixing one from the outside
//
//  Goes through the Updates executor's guestExec, which refuses a guest tagged
//  hyperprox-ignore or on Remote access's "never look inside" list. A reading
//  changes nothing. A fix is one of two: restart a service the last reading
//  listed, or apply Debian's security updates. The caller audits first.
// =============================================================================

import type { ExecResult, GuestListing, GuestRef } from '../updates/executor'
import { parseReading, problemsOf, READ_SCRIPT, restartScript, SECURITY_SCRIPT, TURNKEY_TAG, type Problem, type Reading } from './model'

export interface TkExec {
  listGuests(): Promise<GuestListing[]>
  guestExec(g: GuestRef, script: string, onLine?: undefined, timeoutMs?: number): Promise<ExecResult>
}

export class TurnkeyRefusal extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message) }
}

export interface Appliance { vmid: number; node: string; name: string; running: boolean; vaultItem: string }

/** Containers carrying the turnkey tag. Templates are not appliances. */
export async function appliances(exec: Pick<TkExec, 'listGuests'>): Promise<Appliance[]> {
  return (await exec.listGuests())
    .filter(g => g.type === 'lxc' && !g.template && (g.tags ?? []).includes(TURNKEY_TAG))
    .map(g => ({ vmid: g.vmid, node: g.node, name: g.name, running: g.running, vaultItem: `apps/guest-ct-${g.vmid}` }))
    .sort((a, b) => a.vmid - b.vmid)
}

async function find(exec: TkExec, vmid: number): Promise<GuestListing> {
  const g = (await exec.listGuests()).find(x => x.vmid === vmid && x.type === 'lxc' && !x.template)
  if (!g || !(g.tags ?? []).includes(TURNKEY_TAG)) throw new TurnkeyRefusal(404, 'not_an_appliance', `CT ${vmid} is not tagged ${TURNKEY_TAG}.`)
  return g
}

export async function reading(exec: TkExec, vmid: number): Promise<{ appliance: Appliance; reading: Reading | null; problems: Problem[]; note?: string }> {
  const g = await find(exec, vmid)
  const appliance: Appliance = { vmid: g.vmid, node: g.node, name: g.name, running: g.running, vaultItem: `apps/guest-ct-${g.vmid}` }
  if (!g.running) return { appliance, reading: null, problems: [], note: 'It is stopped, so it cannot be read.' }
  const r = await exec.guestExec(g, READ_SCRIPT, undefined, 60_000)
  const parsed = parseReading(r.output)
  if (!parsed.complete) throw new TurnkeyRefusal(502, 'unreadable', 'The appliance did not answer completely. Try again in a moment.')
  return { appliance, reading: parsed, problems: problemsOf(parsed) }
}

/** Restart a service the appliance's own reading lists; anything else is refused. */
export async function restartService(exec: TkExec, vmid: number, unit: string): Promise<string> {
  const g = await find(exec, vmid)
  const known = await reading(exec, vmid)
  if (!known.reading?.services.some(s => s.unit === unit) && !known.reading?.failed.includes(unit)) throw new TurnkeyRefusal(422, 'unknown_service', `${unit} is not a service this appliance reported.`)
  const r = await exec.guestExec(g, restartScript(unit), undefined, 90_000)
  if (r.code !== 0) throw new TurnkeyRefusal(502, 'restart_failed', `${unit} did not come back: ${r.output.trim().split('\n').pop()?.slice(0, 160) ?? 'no output'}`)
  return `${unit} restarted and is active.`
}

export async function applySecurityUpdates(exec: TkExec, vmid: number): Promise<string> {
  const g = await find(exec, vmid)
  if (!g.running) throw new TurnkeyRefusal(409, 'stopped', 'Start the appliance first.')
  const r = await exec.guestExec(g, SECURITY_SCRIPT, undefined, 15 * 60_000)
  if (r.code !== 0) throw new TurnkeyRefusal(502, 'update_failed', `The updates did not finish: ${r.output.trim().split('\n').pop()?.slice(0, 160) ?? 'no output'}`)
  return 'Security updates applied.'
}
