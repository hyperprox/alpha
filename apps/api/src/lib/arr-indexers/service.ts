// =============================================================================
//  HyperProx — Arr Stack indexers: why one fails, and what to do about it
//
//  The "Needs you" card used to name the failing indexers and send the reader to Advanced. This is the other half:
//
//   status        each failing indexer with its plain reason, read from Prowlarr's own log (Prowlarr's status call says
//                 only "backed off until"), and the actions that fit that reason.
//   act           each audited BEFORE it runs (no entry, nothing done) and read back after:
//                   test          ask Prowlarr to test it now (clears the back-off when it passes);
//                   flaresolverr  put the FlareSolverr tag on it (only when a FlareSolverr proxy exists), then test;
//                   pause         switch it off for 1-30 days; it is switched on again by itself when the days are up;
//                   disable       switch it off and leave it off;
//                   enable        switch it on again;
//                   remove        delete it from Prowlarr (the one destructive step, confirmed on the page);
//                   add           add a public indexer from Prowlarr's own list; Prowlarr tests it first and refuses it
//                                 if it does not work, so a broken one is never added.
//   replacements  public torrent indexers Prowlarr knows that are not added yet, the commonly working ones first.
//
//  Nothing else in Prowlarr is changed: no other indexer, no proxy, no setting. Its key never leaves the plug-in client.
// =============================================================================

import type { CoreEndpointClient } from '../plugin-host'

export class IndexerRefusal extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); this.name = 'IndexerRefusal' }
}

export type CauseKind = 'cloudflare' | 'rate-limit' | 'timeout' | 'blocked' | 'not-found' | 'site-down' | 'dns' | 'certificate' | 'unknown'

export interface Cause { kind: CauseKind; plain: string }

/** A failure message from Prowlarr's log, in a sentence a person can act on. Pure. */
export function classify(raw: string): Cause {
  const t = String(raw ?? '')
  if (/cloudflare|flaresolverr|just a moment|attention required|error code: ?10(20|10)/i.test(t)) return { kind: 'cloudflare', plain: 'The site put up a Cloudflare check that a plain request cannot pass.' }
  if (/429|too ?many ?requests|request limit|rate.?limit|error code: ?1015/i.test(t)) return { kind: 'rate-limit', plain: 'The site is refusing for now because it was asked too many times (HTTP 429). It usually lets go after a pause.' }
  if (/time(d)? ?out|task was canceled|operation was canceled|deadline/i.test(t)) return { kind: 'timeout', plain: 'The site did not answer in time.' }
  if (/name or service not known|no such host|could not be resolved|nodename nor servname|dns/i.test(t)) return { kind: 'dns', plain: 'The site’s address no longer resolves. It has probably moved or shut down.' }
  if (/ssl|certificate|tls|trust relationship/i.test(t)) return { kind: 'certificate', plain: 'The site’s security certificate was refused.' }
  if (/\b40[13]\b|forbidden|unauthori[sz]ed|access denied|banned|blocked/i.test(t)) return { kind: 'blocked', plain: 'The site refused this server (HTTP 401 or 403): it may block this address or want a login.' }
  if (/\b404\b|not found|moved/i.test(t)) return { kind: 'not-found', plain: 'The page Prowlarr searches is gone (HTTP 404). The site changed its address or layout.' }
  if (/\b5\d\d\b|bad gateway|service unavailable|gateway|internal server error|connection (refused|reset)|unable to connect|no route/i.test(t)) return { kind: 'site-down', plain: 'The site is down or not accepting connections right now.' }
  return { kind: 'unknown', plain: 'Prowlarr backed off from it after repeated failures. The log does not say why.' }
}

export interface LogRecord { time?: string; level?: string; logger?: string; message?: string; exception?: string }

/** The newest failure line in the log that is about this indexer (its name or its site's host). Pure. */
export function reasonFromLog(records: LogRecord[], name: string, hosts: string[]): { text: string; at: string | null } | null {
  const n = name.toLowerCase()
  const hs = hosts.map(h => h.toLowerCase()).filter(Boolean)
  const mine = (r: LogRecord) => {
    const t = `${r.message ?? ''}\n${r.exception ?? ''}`.toLowerCase()
    return (n && (t.includes(`[${n}]`) || t.includes(`for ${n}`) || t.includes(`${n}.`) || t.includes(`${n}:`))) || hs.some(h => t.includes(h))
  }
  const bad = (r: LogRecord) => /warn|error|fatal/i.test(String(r.level ?? '')) && /cardigann|indexer|http|cloudflare/i.test(`${r.logger ?? ''} ${r.message ?? ''}`)
  const sorted = [...records].sort((a, b) => String(b.time ?? '').localeCompare(String(a.time ?? '')))
  const hit = sorted.find(r => bad(r) && mine(r))
  return hit ? { text: `${hit.message ?? ''} ${hit.exception ?? ''}`.slice(0, 600), at: hit.time ? String(hit.time) : null } : null
}

export type ActionName = 'test' | 'flaresolverr' | 'pause' | 'disable' | 'enable' | 'remove' | 'add'
export const ACTIONS: ActionName[] = ['test', 'flaresolverr', 'pause', 'disable', 'enable', 'remove', 'add']
export const PAUSE_DAYS = [1, 3, 7, 14, 30]

export interface FailingIndexer {
  id: number
  name: string
  /** 'failing' (backed off), 'paused' (off by HyperProx until a date) */
  state: 'failing' | 'paused'
  since: string | null
  retryAt: string | null
  cause: Cause
  detail: string | null
  /** FlareSolverr can be tried: it is set up in Prowlarr and this indexer does not use it yet. */
  canFlare: boolean
  usesFlare: boolean
  resumeAt: string | null
}

export interface Replacement { definition: string; name: string; description: string; language: string }
export interface IndexerStatus { configured: boolean; failing: FailingIndexer[]; flaresolverr: boolean; checkedAt: string }
export interface IndexerActResult { done: boolean; summary: string; notes: string[]; status: IndexerStatus }

/** The commonly working public torrent sites, in the order they are suggested. The list only ranks Prowlarr's own definitions. */
export const PREFERRED = ['thepiratebay', '1337x', 'limetorrents', 'yts', 'eztv', 'nyaasi', 'torrentdownloads', 'torlock', 'bitsearch', 'solidtorrents', 'magnetdl', 'glodls', 'torrentgalaxy', 'knaben', 'showrss', 'rutor']

/** Prowlarr's public torrent definitions that are not added yet, the preferred first, English first. Pure. */
export function suggest(schema: any[], have: Array<{ definitionName?: string }>, limit = 8): Replacement[] {
  const owned = new Set(have.map(h => String(h.definitionName ?? '').toLowerCase()))
  const rows = (Array.isArray(schema) ? schema : [])
    .filter(s => s && s.privacy === 'public' && s.protocol === 'torrent' && s.implementation === 'Cardigann' && s.supportsSearch !== false)
    .filter(s => !owned.has(String(s.definitionName ?? '').toLowerCase()))
    .map(s => ({ definition: String(s.definitionName), name: String(s.name ?? s.definitionName), description: String(s.description ?? '').slice(0, 160), language: String(s.language ?? '') }))
  const rank = (r: Replacement) => { const i = PREFERRED.indexOf(r.definition.toLowerCase()); return i < 0 ? 100 : i }
  const en = (r: Replacement) => (/^en/i.test(r.language) ? 0 : 1)
  return rows.sort((a, b) => rank(a) - rank(b) || en(a) - en(b) || a.name.localeCompare(b.name)).slice(0, limit)
}

export interface PauseStore { load(): Promise<Record<string, string>>; save(p: Record<string, string>): Promise<void> }
class MemoryPauses implements PauseStore { p: Record<string, string> = {}; async load() { return { ...this.p } } async save(p: Record<string, string>) { this.p = { ...p } } }

export interface IndexerDeps {
  prowlarr(): Promise<CoreEndpointClient | null>
  /** Throws when the entry cannot be written: the action then does not run. */
  audit(action: string, details: Record<string, unknown>): Promise<void>
  now(): number
  pauses?: PauseStore
  sleep?(ms: number): Promise<void>
}

const msg = (e: any) => String(e?.message ?? e).slice(0, 200)
const SCHEMA_TTL_MS = 10 * 60_000

export class IndexerService {
  private pauses: PauseStore
  private schema: { at: number; v: any[] } | null = null
  constructor(private d: IndexerDeps) { this.pauses = d.pauses ?? new MemoryPauses() }

  private async client(): Promise<CoreEndpointClient> {
    const c = await this.d.prowlarr()
    if (!c) throw new IndexerRefusal(503, 'not_ready', 'Prowlarr is not connected to this plug-in yet.')
    return c
  }

  private async flareTagId(c: CoreEndpointClient): Promise<number | null> {
    const proxies = await c.get('/api/v1/indexerproxy').catch(() => null)
    const fs = (Array.isArray(proxies) ? proxies : []).find((p: any) => /flaresolverr/i.test(String(p?.implementation ?? p?.name ?? '')))
    const tag = Array.isArray(fs?.tags) ? fs.tags.find((t: unknown) => Number.isInteger(t)) : undefined
    return Number.isInteger(tag) ? tag : null
  }

  private async logFor(c: CoreEndpointClient): Promise<LogRecord[]> {
    const r = await c.get('/api/v1/log?page=1&pageSize=400&sortKey=time&sortDirection=descending&level=warn', 20_000).catch(() => null)
    return Array.isArray(r?.records) ? r.records : []
  }

  /** Switch back on whatever a pause has run out for. Called on every read and by the timer. */
  async resumeDue(): Promise<number[]> {
    const p = await this.pauses.load()
    const due = Object.entries(p).filter(([, until]) => Date.parse(until) <= this.d.now()).map(([id]) => Number(id))
    if (!due.length) return []
    const c = await this.d.prowlarr(); if (!c) return []
    const done: number[] = []
    for (const id of due) {
      try {
        const ix = await c.get(`/api/v1/indexer/${id}`)
        await this.d.audit('arr.indexer.resume', { id, name: String(ix?.name ?? '') })
        if (ix && !ix.enable) await c.put!(`/api/v1/indexer/${id}`, { ...ix, enable: true })
        done.push(id)
      } catch (e) { if (/HTTP 404/.test(msg(e))) done.push(id) }
    }
    if (done.length) { const left = await this.pauses.load(); for (const id of done) delete left[String(id)]; await this.pauses.save(left) }
    return done
  }

  async status(): Promise<IndexerStatus> {
    const checkedAt = new Date(this.d.now()).toISOString()
    const c = await this.d.prowlarr()
    if (!c) return { configured: false, failing: [], flaresolverr: false, checkedAt }
    await this.resumeDue().catch(() => [])
    const [indexers, status, flareTag, pauses] = await Promise.all([
      c.get('/api/v1/indexer'), c.get('/api/v1/indexerstatus').catch(() => []), this.flareTagId(c), this.pauses.load(),
    ])
    const now = this.d.now()
    const list: any[] = Array.isArray(indexers) ? indexers : []
    const backed = new Map<number, any>((Array.isArray(status) ? status : []).filter((s: any) => s?.disabledTill && Date.parse(String(s.disabledTill)) > now).map((s: any) => [Number(s.indexerId), s]))
    const rows = list.filter(i => (i.enable && backed.has(Number(i.id))) || (!i.enable && pauses[String(i.id)]))
    const log = rows.length ? await this.logFor(c) : []
    const failing: FailingIndexer[] = rows.map(i => {
      const id = Number(i.id)
      const usesFlare = flareTag !== null && Array.isArray(i.tags) && i.tags.includes(flareTag)
      if (!i.enable) {
        return { id, name: String(i.name), state: 'paused' as const, since: null, retryAt: null, cause: { kind: 'unknown' as const, plain: 'Paused on purpose.' }, detail: null, canFlare: false, usesFlare, resumeAt: pauses[String(id)] ?? null }
      }
      const st = backed.get(id)
      const hosts = (Array.isArray(i.indexerUrls) ? i.indexerUrls : []).map((u: string) => { try { return new URL(u).hostname } catch { return '' } })
      const found = reasonFromLog(log, String(i.name), hosts)
      const cause = found ? classify(found.text) : classify('')
      const cf = cause.kind === 'cloudflare'
      return {
        id, name: String(i.name), state: 'failing' as const, since: st?.initialFailure ?? null, retryAt: st?.disabledTill ?? null,
        cause: cf && usesFlare ? { kind: 'cloudflare' as const, plain: 'The site’s Cloudflare check is still not passing, even through FlareSolverr.' } : cause,
        detail: found ? found.text.replace(/https?:\/\/\S+/g, u => { try { return new URL(u).origin } catch { return '' } }).slice(0, 240) : null,
        canFlare: flareTag !== null && !usesFlare && (cf || cause.kind === 'unknown' || cause.kind === 'blocked'),
        usesFlare, resumeAt: null,
      }
    })
    return { configured: true, failing: failing.sort((a, b) => a.name.localeCompare(b.name)), flaresolverr: flareTag !== null, checkedAt }
  }

  async replacements(): Promise<Replacement[]> {
    const c = await this.client()
    if (!this.schema || this.d.now() - this.schema.at > SCHEMA_TTL_MS) this.schema = { at: this.d.now(), v: await c.get('/api/v1/indexer/schema', 60_000) }
    const have = await c.get('/api/v1/indexer')
    return suggest(this.schema.v, Array.isArray(have) ? have : [])
  }

  private async runTest(c: CoreEndpointClient, ix: any): Promise<{ ok: boolean; why: Cause | null }> {
    try { await c.post!('/api/v1/indexer/test', ix, 120_000); return { ok: true, why: null } } catch {
      const found = reasonFromLog(await this.logFor(c), String(ix.name), (ix.indexerUrls ?? []).map((u: string) => { try { return new URL(u).hostname } catch { return '' } }))
      return { ok: false, why: classify(found?.text ?? '') }
    }
  }

  async act(a: { action: ActionName; id?: number; days?: number; definition?: string }, by: string): Promise<IndexerActResult> {
    const c = await this.client()
    const notes: string[] = []
    const finish = async (done: boolean, summary: string): Promise<IndexerActResult> => ({ done, summary, notes, status: await this.status() })
    if (a.action === 'add') {
      const def = String(a.definition ?? '')
      const have = await c.get('/api/v1/indexer')
      const choice = (await this.replacements()).find(r => r.definition === def)
      if (!choice) throw new IndexerRefusal(400, 'bad_request', 'That indexer is not one Prowlarr offers, or it is already added.')
      const schema = this.schema!.v.find((s: any) => s.definitionName === def)
      const profile = (Array.isArray(have) ? have : []).find((h: any) => Number.isInteger(h.appProfileId))?.appProfileId ?? 1
      await this.d.audit('arr.indexer.add', { definition: def, by })
      try { await c.post!('/api/v1/indexer', { ...schema, enable: true, appProfileId: profile, tags: [] }, 120_000) } catch (e) {
        return finish(false, `${choice.name} was not added: Prowlarr tested it first and it did not pass (${msg(e)}).`)
      }
      const after = await c.get('/api/v1/indexer')
      const ok = (Array.isArray(after) ? after : []).some((h: any) => String(h.definitionName).toLowerCase() === def.toLowerCase() && h.enable)
      return finish(ok, ok ? `${choice.name} is added and passed Prowlarr’s test.` : `${choice.name} was not found in Prowlarr afterwards.`)
    }
    const id = Number(a.id)
    if (!Number.isInteger(id) || id < 1) throw new IndexerRefusal(400, 'bad_request', 'Name the indexer.')
    const ix = await c.get(`/api/v1/indexer/${id}`).catch(() => null)
    if (!ix?.name) throw new IndexerRefusal(404, 'not_found', 'Prowlarr has no such indexer any more.')
    const name = String(ix.name)
    const put = (body: any) => c.put!(`/api/v1/indexer/${id}`, body, 30_000)

    if (a.action === 'test') {
      await this.d.audit('arr.indexer.test', { id, name, by })
      const t = await this.runTest(c, ix)
      return finish(t.ok, t.ok ? `${name} passed Prowlarr’s test and is searching again.` : `${name} still fails: ${t.why?.plain ?? 'no reason given'}`)
    }
    if (a.action === 'flaresolverr') {
      const tag = await this.flareTagId(c)
      if (tag === null) throw new IndexerRefusal(409, 'no_flaresolverr', 'FlareSolverr is not set up in Prowlarr, so there is nothing to attach.')
      await this.d.audit('arr.indexer.flaresolverr', { id, name, by })
      const tags = [...new Set([...(Array.isArray(ix.tags) ? ix.tags : []), tag])]
      await put({ ...ix, tags })
      const back = await c.get(`/api/v1/indexer/${id}`)
      if (!Array.isArray(back?.tags) || !back.tags.includes(tag)) return finish(false, `The FlareSolverr tag did not stick on ${name}.`)
      notes.push('The FlareSolverr tag is on it.')
      const t = await this.runTest(c, back)
      return finish(t.ok, t.ok ? `${name} now goes through FlareSolverr and passed Prowlarr’s test.` : `${name} goes through FlareSolverr now but still fails: ${t.why?.plain ?? 'no reason given'}`)
    }
    if (a.action === 'pause' || a.action === 'disable') {
      const days = a.action === 'pause' ? Number(a.days) : 0
      if (a.action === 'pause' && !PAUSE_DAYS.includes(days)) throw new IndexerRefusal(400, 'bad_request', `Pause for ${PAUSE_DAYS.join(', ')} days.`)
      await this.d.audit(`arr.indexer.${a.action}`, { id, name, days, by })
      const resumeAt = days ? new Date(this.d.now() + days * 86_400_000).toISOString() : null
      if (resumeAt) { const p = await this.pauses.load(); p[String(id)] = resumeAt; await this.pauses.save(p) }
      await put({ ...ix, enable: false })
      const back = await c.get(`/api/v1/indexer/${id}`)
      const off = back && back.enable === false
      return finish(!!off, off ? (days ? `${name} is switched off for ${days} ${days === 1 ? 'day' : 'days'} and comes back by itself.` : `${name} is switched off. It stays in Prowlarr; switch it on again any time.`) : `${name} did not switch off.`)
    }
    if (a.action === 'enable') {
      await this.d.audit('arr.indexer.enable', { id, name, by })
      const p = await this.pauses.load(); if (p[String(id)]) { delete p[String(id)]; await this.pauses.save(p) }
      await put({ ...ix, enable: true })
      const back = await c.get(`/api/v1/indexer/${id}`)
      return finish(!!back?.enable, back?.enable ? `${name} is switched on again.` : `${name} did not switch on.`)
    }
    if (a.action === 'remove') {
      await this.d.audit('arr.indexer.remove', { id, name, by })
      await c.delete(`/api/v1/indexer/${id}`, 30_000)
      const after = await c.get('/api/v1/indexer')
      const gone = !(Array.isArray(after) ? after : []).some((h: any) => Number(h.id) === id)
      const p = await this.pauses.load(); if (p[String(id)]) { delete p[String(id)]; await this.pauses.save(p) }
      return finish(gone, gone ? `${name} is removed from Prowlarr.` : `${name} is still in Prowlarr.`)
    }
    throw new IndexerRefusal(400, 'bad_request', 'Name the action.')
  }
}
