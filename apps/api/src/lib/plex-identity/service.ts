// =============================================================================
//  HyperProx — Plex.tv identity: the check, the two fixes, and the alert
//
//  Check      plex.tv's record of the server (its device list, read with the Plex plug-in's own saved token) against the
//             server's machine id. Read-only. Run when a page asks (at most every 20 seconds) and every five minutes by
//             the watcher, which raises an alert through the notification bus after two bad looks in a row.
//  Fix 1      "Re-register with Plex.tv": restart the Plex service so it writes its own record again, wait, check again.
//             Only ever after a person confirmed on the page (routes/plex-identity.ts). Now, or as soon as nobody is
//             watching (checked every 30 seconds, for at most six hours), never otherwise.
//  Fix 2      "Repair Plex link": for a record that Home Assistant's Plex integration wrote: delete exactly the Plex
//             entries of Home Assistant that the check flags (domain "plex", re-listed by Home Assistant itself just
//             before), then Fix 1. Adding Plex again in Home Assistant is one step only a person can do: it is a sign-in
//             at plex.tv.
//
//  Nothing here holds a secret: the plex.tv read and the Home Assistant call go through the vault-backed clients the
//  deps hand in, and no value that came from either is put in an error or a log line.
// =============================================================================

import type { NotifyEventInput } from '../notify/types'
import {
  ALERT_AFTER, HA_NEXT_STEP, alertStep, assessIdentity, flaggedEntries, parseResources, unknownCheck,
  type AlertState, type HaPlexEntry, type IdentityCheck,
} from './logic'

export class IdentityRefusal extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); this.name = 'IdentityRefusal' }
}

/** The Plex connection as far as this feature uses it: reads, and the plex.tv read with the plug-in's token. */
export interface PlexLink {
  get(path: string, timeoutMs?: number): Promise<any>
  textAt?(origin: string, path: string, timeoutMs?: number, extraHeaders?: Record<string, string>): Promise<string>
}

export interface Watcher { user: string; title: string }
export interface Watching { count: number; people: Watcher[] }

export interface HaLink {
  /** The Plex entries, or an error sentence. null: no Home Assistant is set up. */
  entries(): Promise<{ entries: HaPlexEntry[] } | { error: string } | null>
  /** Delete one entry. Throws (a sentence) when Home Assistant refuses or the entry is not a Plex one. */
  remove(entryId: string): Promise<void>
}

export interface IdentityDeps {
  plex(): Promise<PlexLink | null>
  clientId(): Promise<string>
  ha(): Promise<HaLink | null>
  /** Restart the Plex service in its guest. */
  restart(): Promise<{ ok: boolean; message: string }>
  audit(action: string, details: Record<string, unknown>): Promise<void>
  publish(e: NotifyEventInput): Promise<void>
  state: { load(): AlertState; save(s: AlertState): void }
  now(): number
  sleep(ms: number): Promise<void>
  unlocked(): boolean
  log?(m: string): void
  /** How long after the restart before looking (default 60 s), the extra looks after that and the gap between them. */
  settleMs?: number
  recheckMs?: number
  rechecks?: number
  /** How often "when nobody is watching" looks (default 30 s) and how long it waits at most (default 6 hours). */
  idlePollMs?: number
  idleCapMs?: number
  /** How long a look is reused (default 20 s). */
  cacheMs?: number
}

export type JobPhase = 'waiting-idle' | 'restarting' | 'settling' | 'done'
export interface IdentityJob {
  mode: 'now' | 'idle'
  phase: JobPhase
  startedAt: number
  by: string
  /** With the Home Assistant repair: what was removed there. */
  removed?: string[]
  /** Set when the job is over. */
  result?: { fixed: boolean; message: string; check: IdentityCheck | null }
  /** Idle mode: the latest count of people watching, and when the wait gives up. */
  watching?: number | null
  giveUpAt?: number
}

export interface HaView {
  entries: Array<{ entryId: string; title: string; state: string; flagged: boolean }>
  /** The check this card is about: plex.tv shows Home Assistant on the server's id. */
  clash: boolean
  /** Entries could be flagged as the cause. False with a clash: Home Assistant has several Plex entries and none is named like the server. */
  canRepair: boolean
  message: string
  nextStep: string
}

export interface IdentityView {
  configured: boolean
  check: IdentityCheck | null
  /** Names go to operators and up (the route trims them for a viewer). */
  watching: Watching | null
  job: IdentityJob | null
  ha: HaView | null
}

const wordsPeople = (n: number) => `${n} ${n === 1 ? 'person is' : 'people are'}`

/** "ann (Paper Moons), bo (Harbour Lights) and 2 more". */
export function whoWords(w: Watching): string {
  const shown = w.people.slice(0, 3).map(p => `${p.user} (${p.title})`)
  const more = w.count - shown.length
  return shown.join(', ') + (more > 0 ? ` and ${more} more` : '')
}

export class IdentityService {
  private memo: { at: number; check: IdentityCheck } | null = null
  private job: IdentityJob | null = null
  private cancelled = false
  private watching_ = false
  private alert: AlertState | null = null

  constructor(private d: IdentityDeps) {}

  // ── reading ───────────────────────────────────────────────────────────────

  /** Who is watching right now, or null when Plex could not be asked. */
  async watching(): Promise<Watching | null> {
    const plex = await this.d.plex().catch(() => null)
    if (!plex) return null
    try {
      const body = await plex.get('/status/sessions', 8000)
      const rows: any[] = Array.isArray(body?.MediaContainer?.Metadata) ? body.MediaContainer.Metadata : []
      const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '')
      return {
        count: rows.length,
        people: rows.slice(0, 20).map(m => ({
          user: text(m?.User?.title, 40) || 'someone',
          title: text(m?.type === 'episode' ? m?.grandparentTitle : m?.title, 60) || 'something',
        })),
      }
    } catch { return null }
  }

  /** plex.tv's record against the server's machine id. Reused for a few seconds unless `fresh`. */
  async check(fresh = false): Promise<IdentityCheck> {
    const now = this.d.now()
    if (!fresh && this.memo && now - this.memo.at < (this.d.cacheMs ?? 20_000)) return this.memo.check
    const c = await this.read()
    this.memo = { at: this.d.now(), check: c }
    return c
  }

  private async read(): Promise<IdentityCheck> {
    const now = this.d.now()
    const plex = await this.d.plex().catch(() => null)
    if (!plex) return unknownCheck('Add your Plex server and its token to the Plex plug-in first.', now)
    let machine = ''
    try { machine = String((await plex.get('/identity', 10_000))?.MediaContainer?.machineIdentifier ?? '') } catch { /* below */ }
    if (!/^[A-Za-z0-9-]{8,80}$/.test(machine)) return unknownCheck('HyperProx could not read the server\'s own identity, so it could not compare it with plex.tv.', now)
    if (!plex.textAt) return unknownCheck('This Plex connection cannot reach plex.tv.', now)
    let text: string
    try {
      text = await plex.textAt('https://plex.tv', '/api/v2/resources?includeHttps=1', 20_000, {
        'X-Plex-Client-Identifier': await this.d.clientId(), 'X-Plex-Product': 'HyperProx',
      })
    } catch (e: any) {
      const msg = String(e?.message ?? '')
      const refused = /HTTP 40[13]\b/.test(msg)
      // What went wrong, without anything that could carry a secret: the status, or a short plain reason.
      const http = /HTTP (\d{3})\b/.exec(msg)?.[1]
      const why = http ? `plex.tv answered HTTP ${http}` : msg.replace(/https?:\/\/\S+/g, '').replace(/[^\x20-\x7e]+/g, ' ').replace(/X-Plex-Token\S*/gi, '').trim().slice(0, 80) || 'no answer'
      return unknownCheck(refused ? 'Plex.tv did not accept the Plex token HyperProx has saved, so its record could not be read. Use Sign in with Plex on this page to save a fresh one.' : `HyperProx could not read plex.tv just now (${why}).`, now)
    }
    const list = parseResources(text)
    if (!list.length) return unknownCheck('Plex.tv answered with no devices at all, which is not something HyperProx can judge.', now)
    return assessIdentity(list, machine, now)
  }

  async haView(check: IdentityCheck | null): Promise<HaView | null> {
    const ha = await this.d.ha().catch(() => null)
    if (!ha) return null
    const got = await ha.entries().catch(() => ({ error: 'Home Assistant did not answer.' }) as { error: string })
    if (!got) return null
    if ('error' in got) return { entries: [], clash: false, canRepair: false, message: got.error, nextStep: HA_NEXT_STEP }
    const flagged = check ? flaggedEntries(check, got.entries) : []
    const ids = new Set(flagged.map(e => e.entryId))
    const clash = !!check && check.state === 'problem' && check.homeAssistantClash
    const message = clash
      ? flagged.length
        ? `Home Assistant's Plex integration is the cause: plex.tv lists your server as a Home Assistant remote. ${flagged.length === 1 ? 'The entry' : 'The entries'} "${flagged.map(e => e.title).join('", "')}" can be repaired here.`
        : `Plex.tv lists your server as a Home Assistant remote, and Home Assistant has ${got.entries.length ? `${got.entries.length} Plex entries and none is named like your server` : 'no Plex entry'}, so HyperProx will not guess which to remove. Remove the right one in Home Assistant under Settings, Devices & services.`
      : got.entries.length ? 'Home Assistant\'s Plex integration is not interfering with your server.' : 'Home Assistant has no Plex integration.'
    return { entries: got.entries.map(e => ({ entryId: e.entryId, title: e.title, state: e.state, flagged: ids.has(e.entryId) })), clash, canRepair: flagged.length > 0, message, nextStep: HA_NEXT_STEP }
  }

  async view(fresh = false): Promise<IdentityView> {
    const plex = await this.d.plex().catch(() => null)
    if (!plex) return { configured: false, check: null, watching: null, job: this.job, ha: null }
    const check = await this.check(fresh)
    const [watching, ha] = await Promise.all([this.watching(), this.haView(check)])
    return { configured: true, check, watching, job: this.job, ha }
  }

  /** A job in progress (not yet done). */
  get active(): IdentityJob | null { return this.job && this.job.phase !== 'done' ? this.job : null }
  get jobNow(): IdentityJob | null { return this.job }

  // ── Fix 1: re-register with plex.tv ────────────────────────────────────────

  /** Start the restart (now, or when nobody is watching). Returns at once; the job reports its own progress. */
  async reregister(mode: 'now' | 'idle', by: string): Promise<IdentityJob> {
    if (mode !== 'now' && mode !== 'idle') throw new IdentityRefusal(400, 'bad_request', 'Choose "now" or "when nobody is watching".')
    if (this.active) throw new IdentityRefusal(409, 'in_progress', 'A Plex re-registration is already running. Wait for it to finish.')
    const check = await this.check(true)
    if (check.state === 'unknown') throw new IdentityRefusal(409, 'unknown', `${check.headline} Nothing was restarted.`)
    if (check.state === 'ok') throw new IdentityRefusal(409, 'nothing_to_fix', 'Plex.tv already lists your server correctly, so there is nothing to re-register. Nothing was restarted.')
    await this.d.audit('plex.identity.reregister', { by, mode, problems: check.problems.map(p => p.code), platform: check.record?.platform ?? null })
    return this.begin(mode, by)
  }

  private begin(mode: 'now' | 'idle', by: string, removed?: string[]): IdentityJob {
    const job: IdentityJob = { mode, phase: mode === 'idle' ? 'waiting-idle' : 'restarting', startedAt: this.d.now(), by, ...(removed ? { removed } : {}) }
    if (mode === 'idle') { job.giveUpAt = job.startedAt + (this.d.idleCapMs ?? 6 * 3600_000); job.watching = null }
    this.job = job
    this.cancelled = false
    void this.run(job).catch(e => {
      job.phase = 'done'; job.result = { fixed: false, message: 'The re-registration stopped unexpectedly. The details are in the log.', check: null }
      this.d.log?.(`[plex-identity] the job failed: ${String(e?.message ?? e).slice(0, 200)}`)
    })
    return job
  }

  /** Stop waiting for "when nobody is watching". Does nothing once the restart has begun. */
  cancel(by: string): boolean {
    const j = this.job
    if (!j || j.phase !== 'waiting-idle') return false
    this.cancelled = true
    j.phase = 'done'; j.result = { fixed: false, message: 'Cancelled. Plex was not restarted.', check: null }
    void this.d.audit('plex.identity.cancel', { by }).catch(() => undefined)
    return true
  }

  private async run(job: IdentityJob): Promise<void> {
    if (job.mode === 'idle') {
      for (;;) {
        if (this.cancelled || job.phase === 'done') return
        const w = await this.watching()
        job.watching = w ? w.count : null
        // Only a successful look that says nobody is watching starts the restart. A look that failed keeps waiting.
        if (w && w.count === 0) break
        if (this.d.now() >= (job.giveUpAt ?? 0)) {
          job.phase = 'done'
          job.result = { fixed: false, message: 'Someone was watching for the whole wait, so Plex was not restarted. Nothing was changed. Try again later.', check: null }
          await this.d.audit('plex.identity.reregister.result', { by: job.by, fixed: false, restarted: false, why: 'never idle' }).catch(() => undefined)
          return
        }
        await this.d.sleep(this.d.idlePollMs ?? 30_000)
      }
      if (this.cancelled) return
      job.phase = 'restarting'
    }
    await this.d.audit('plex.identity.restart', { by: job.by, mode: job.mode }).catch(() => undefined)
    const r = await this.d.restart().catch((e: any) => ({ ok: false, message: String(e?.message ?? 'The restart did not run.').slice(0, 200) }))
    if (!r.ok) {
      job.phase = 'done'; job.result = { fixed: false, message: r.message, check: null }
      await this.d.audit('plex.identity.reregister.result', { by: job.by, fixed: false, restarted: false, why: r.message.slice(0, 160) }).catch(() => undefined)
      return
    }
    job.phase = 'settling'
    await this.d.sleep(this.d.settleMs ?? 60_000)
    let check = await this.check(true)
    for (let i = 0; i < (this.d.rechecks ?? 2) && check.state !== 'ok'; i++) {
      await this.d.sleep(this.d.recheckMs ?? 30_000)
      check = await this.check(true)
    }
    const fixed = check.state === 'ok'
    job.phase = 'done'
    job.result = {
      fixed, check,
      message: fixed ? 'Plex was restarted and plex.tv now lists it as a server again.'
        : check.state === 'unknown' ? `Plex was restarted, but ${check.headline.charAt(0).toLowerCase()}${check.headline.slice(1)}`
        : `Plex was restarted, but plex.tv still shows the wrong record: ${check.headline} If Home Assistant's Plex integration is the cause, use Repair Plex link.`,
    }
    await this.d.audit('plex.identity.reregister.result', { by: job.by, fixed, restarted: true, state: check.state, problems: check.problems.map(p => p.code) }).catch(() => undefined)
    if (fixed) void this.tick().catch(() => undefined)
  }

  // ── Fix 2: repair the Home Assistant link ──────────────────────────────────

  /** What a repair would remove and why, or a refusal. Read-only. */
  async plan(): Promise<{ check: IdentityCheck; remove: HaPlexEntry[] }> {
    const ha = await this.d.ha().catch(() => null)
    if (!ha) throw new IdentityRefusal(409, 'no_ha', 'No Home Assistant is set up in HyperProx.')
    const check = await this.check(true)
    if (check.state !== 'problem' || !check.homeAssistantClash) throw new IdentityRefusal(409, 'no_clash', 'Plex.tv does not show Home Assistant on your server\'s record, so there is nothing to repair. Nothing was changed.')
    const got = await ha.entries()
    if (!got) throw new IdentityRefusal(409, 'no_ha', 'No Home Assistant is set up in HyperProx.')
    if ('error' in got) throw new IdentityRefusal(502, 'ha_failed', got.error)
    const remove = flaggedEntries(check, got.entries)
    if (!remove.length) throw new IdentityRefusal(409, 'cannot_tell', 'Home Assistant has more than one Plex entry and none is named like your server, so HyperProx will not guess which to remove. Remove the right one in Home Assistant under Settings, Devices & services, then use Re-register with Plex.tv.')
    return { check, remove }
  }

  /**
   * Delete exactly the flagged Plex entries (each re-checked by Home Assistant's own list), prove they are gone, then
   * start the Plex re-registration. If any step before the restart fails, Plex is not restarted.
   */
  async repair(mode: 'now' | 'idle', by: string): Promise<{ removed: string[]; job: IdentityJob; nextStep: string }> {
    if (mode !== 'now' && mode !== 'idle') throw new IdentityRefusal(400, 'bad_request', 'Choose "now" or "when nobody is watching".')
    if (this.active) throw new IdentityRefusal(409, 'in_progress', 'A Plex re-registration is already running. Wait for it to finish.')
    const { check, remove } = await this.plan()
    const ha = (await this.d.ha())!
    await this.d.audit('plex.identity.ha.delete', { by, entries: remove.map(e => e.title), platform: check.record?.platform ?? null })
    const gone: string[] = []
    for (const e of remove) {
      try { await ha.remove(e.entryId) } catch (err: any) {
        await this.d.audit('plex.identity.ha.delete.result', { by, removed: gone, failed: e.title }).catch(() => undefined)
        throw new IdentityRefusal(502, 'ha_failed', `Home Assistant did not remove "${e.title}": ${String(err?.message ?? 'it refused').slice(0, 160)} Plex was not restarted.${gone.length ? ` Already removed: ${gone.join(', ')}.` : ''}`)
      }
      gone.push(e.title)
    }
    const left = await ha.entries().catch(() => null)
    const still = left && !('error' in left) ? left.entries.filter(e => remove.some(r => r.entryId === e.entryId)) : []
    await this.d.audit('plex.identity.ha.delete.result', { by, removed: gone, stillThere: still.length }).catch(() => undefined)
    if (still.length) throw new IdentityRefusal(502, 'ha_failed', `Home Assistant still lists "${still[0].title}". Plex was not restarted.`)
    await this.d.audit('plex.identity.reregister', { by, mode, problems: check.problems.map(p => p.code), via: 'repair' })
    return { removed: gone, job: this.begin(mode, by, gone), nextStep: HA_NEXT_STEP }
  }

  // ── the alert ──────────────────────────────────────────────────────────────

  /** One look for the alert. Does nothing while locked, while a fix is running, or when Plex is not set. */
  async tick(): Promise<void> {
    if (this.watching_ || !this.d.unlocked() || this.active) return
    this.watching_ = true
    try {
      if (!(await this.d.plex().catch(() => null))) return
      const check = await this.check(true)
      if (!this.alert) this.alert = this.d.state.load()
      const { next, fire, clear } = alertStep(this.alert, check.state)
      const changed = JSON.stringify(next) !== JSON.stringify(this.alert)
      this.alert = next
      if (changed) { try { this.d.state.save(next) } catch (e: any) { this.d.log?.(`[plex-identity] the alert state could not be saved: ${String(e?.message ?? e).slice(0, 120)}`) } }
      if (fire) {
        const ha = check.homeAssistantClash
        await this.d.publish({
          type: 'plex.identity', severity: 'warning', fingerprint: 'plex-identity',
          title: 'Plex.tv lists your Plex server wrongly',
          lines: [check.headline, ha ? 'Home Assistant\'s Plex integration wrote that record. The Plex page has a Repair Plex link button that fixes it.' : 'The Plex page has a Re-register with Plex.tv button that fixes it.'],
          plain: [check.record?.platform ?? ''].filter(Boolean),
          link: '/plugins/plex', linkLabel: 'Open the Plex page', where: 'Plex page',
        }).catch(e => this.d.log?.(`[plex-identity] the alert could not be sent: ${String(e?.message ?? e).slice(0, 120)}`))
      }
      if (clear) {
        await this.d.publish({
          type: 'plex.identity', severity: 'info', fingerprint: 'plex-identity', resolved: true,
          title: 'Plex.tv lists your Plex server correctly again',
          link: '/plugins/plex', linkLabel: 'Open the Plex page', where: 'Plex page',
        }).catch(e => this.d.log?.(`[plex-identity] the all-clear could not be sent: ${String(e?.message ?? e).slice(0, 120)}`))
      }
    } finally { this.watching_ = false }
  }
}

/** The watch: the first look two minutes after start, then every five. Returns the stop. */
export function startIdentityWatch(svc: { tick(): Promise<unknown> }, log?: (m: string) => void, everyMs = 5 * 60_000, firstMs = 2 * 60_000): () => void {
  const go = () => { svc.tick().catch(e => log?.(`[plex-identity] watch failed: ${String(e?.message ?? e).slice(0, 120)}`)) }
  const first = setTimeout(go, firstMs)
  const every = setInterval(go, everyMs)
  first.unref?.(); every.unref?.()
  return () => { clearTimeout(first); clearInterval(every) }
}

export { ALERT_AFTER, wordsPeople }
