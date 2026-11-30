// =============================================================================
//  HyperProx — Proxmox Backup Server: "Test this backup"
//
//  Restores a snapshot to a throwaway guest with its network disconnected, checks that it boots, then removes the
//  throwaway. The throwaway is destroyed only when it carries HyperProx's test tag AND its number and description
//  are the ones this run made: a guest anyone else made is never touched, whatever the number says.
// =============================================================================

import { BackupRefusal, seg, type Loaded } from './context'
import { type JobCtx } from './jobstore'
import { hasTag, nowOf, restoreNew, TEST_TAG, type Env, type NewParams } from './restore'

export interface TestResult { booted: boolean; checks: string[]; removed: boolean; vmid: number }

/** Is this guest the throwaway this run made? */
export function isOurThrowaway(conf: Record<string, unknown> | null, runId: string): boolean {
  return !!conf && hasTag(conf.tags, TEST_TAG) && String(conf.description ?? '').includes(`restore-test ${runId}`)
}

export async function runRestoreTest(env: Env, c: JobCtx, l: Loaded, p: Omit<NewParams, 'disconnected' | 'start' | 'tag' | 'note'>, runId: string): Promise<TestResult> {
  const type = p.source.type === 'ct' ? 'lxc' : 'qemu'
  const base = `/nodes/${seg(p.node)}/${type}/${p.vmid}`
  const sleep = env.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))
  const checks: string[] = []
  let booted = false
  let made = false
  let failure: unknown = null
  try {
    try {
      await restoreNew(env, c, l, { ...p, disconnected: true, start: false, tag: TEST_TAG, note: `restore-test ${runId}: a throwaway made by HyperProx to prove a backup restores; it is removed when the test ends.` })
      made = true
    } catch (e) {
      // The restore may have created the guest before failing: look, so a half-made throwaway is removed too.
      made = await env.pve.fetchStrict<any>(`${base}/config`).then(() => true, () => false)
      throw e
    }
    await c.step('Boot it')
    const st = await env.pve.fetchStrict<string>(`${base}/status/start`, 'POST')
    // A start is a task for both kinds.
    const until = nowOf(env) + 240_000
    for (;;) {
      const t = await env.pve.fetchStrict<any>(`/nodes/${seg(p.node)}/tasks/${seg(st)}/status`)
      if (t?.status === 'stopped') { if (t.exitstatus !== 'OK') throw new Error(`The throwaway would not start: ${String(t.exitstatus).slice(0, 200)}`); break }
      if (nowOf(env) > until) throw new Error('The throwaway did not start in time.')
      await sleep(env.pollMs ?? 2000)
    }
    checks.push('started')
    const settle = env.pollMs === undefined ? 25_000 : 0
    let cur: any = null
    const end = nowOf(env) + 120_000
    for (;;) {
      cur = await env.pve.fetchStrict<any>(`${base}/status/current`)
      const up = Number(cur?.uptime ?? 0)
      if (cur?.status === 'running' && (type === 'lxc' || up >= 15)) break
      if (nowOf(env) > end) throw new Error(`The throwaway is ${cur?.status ?? 'unknown'} and did not stay up.`)
      await sleep(env.pollMs ?? 2000)
    }
    checks.push(`running, up ${Math.round(Number(cur?.uptime ?? 0))} s`)
    if (settle) await sleep(settle)
    cur = await env.pve.fetchStrict<any>(`${base}/status/current`)
    if (cur?.status !== 'running') throw new Error(`The throwaway stopped by itself after starting (${cur?.status}).`)
    checks.push('still running after settling')
    if (type === 'qemu') {
      const conf = await env.pve.fetchStrict<Record<string, unknown>>(`${base}/config`)
      if (/(^|,)enabled=1|^1$/.test(String(conf.agent ?? ''))) {
        let pinged = false
        for (let i = 0; i < 24 && !pinged; i++) { pinged = await env.pve.fetchStrict(`${base}/agent/ping`, 'POST').then(() => true, () => false); if (!pinged) await sleep(env.pollMs ?? 5000) }
        checks.push(pinged ? 'its guest agent answered' : 'its guest agent did not answer (the guest runs, but the agent may not be installed)')
      }
    }
    booted = true
    await c.done('Boot it', checks.join('; '))
  } catch (e) { failure = e }

  // Always remove it again, and only what is provably ours.
  let removed = !made
  if (made) {
    await c.step('Remove the throwaway')
    try {
      const conf = await env.pve.fetchStrict<Record<string, unknown>>(`${base}/config`).catch(() => null)
      if (!conf) removed = true
      else if (!isOurThrowaway(conf, runId)) throw new Error(`${p.vmid} does not carry this test's tag and description, so it was NOT removed.`)
      else {
        const cur = await env.pve.fetchStrict<any>(`${base}/status/current`).catch(() => null)
        if (cur?.status === 'running') {
          const sp = await env.pve.fetchStrict<string>(`${base}/status/stop`, 'POST')
          for (let i = 0; i < 90; i++) { const t = await env.pve.fetchStrict<any>(`/nodes/${seg(p.node)}/tasks/${seg(sp)}/status`).catch(() => null); if (t?.status === 'stopped') break; await sleep(env.pollMs ?? 2000) }
        }
        const dp = await env.pve.fetchStrict<string>(`${base}?purge=1`, 'DELETE')
        for (let i = 0; i < 180; i++) { const t = await env.pve.fetchStrict<any>(`/nodes/${seg(p.node)}/tasks/${seg(dp)}/status`).catch(() => null); if (t?.status === 'stopped') { if (t.exitstatus !== 'OK') throw new Error(`The delete ended with: ${t.exitstatus}`); break }; await sleep(env.pollMs ?? 2000) }
        const left = await env.pve.fetchStrict<any[]>('/cluster/resources?type=vm')
        removed = !left.some(r => Number(r?.vmid) === p.vmid)
        if (!removed) throw new Error(`${p.vmid} is still listed after the delete.`)
      }
      await c.done('Remove the throwaway', `${p.vmid} is removed (read back).`)
    } catch (e: any) {
      await c.done('Remove the throwaway', `Could not remove ${p.vmid}: ${String(e?.message ?? e).slice(0, 200)}`, 'failed')
      if (!failure) failure = e
    }
  }
  if (failure) {
    const w = String((failure as any)?.message ?? failure)
    throw new BackupRefusal('test_failed', `${w}${removed ? '' : ` The throwaway ${p.vmid} is still there on ${p.node}: remove it by hand (it is tagged ${TEST_TAG}).`}`, 500, { checks, removed })
  }
  return { booted, checks, removed, vmid: p.vmid }
}
export type { Loaded }
