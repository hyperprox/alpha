// =============================================================================
//  HyperProx — Plex Library view: browse, then remove a show, a season, some
//  episodes or a movie
//
//  Reads come from the same cached reading as Clear-out (lib/plex-clearout),
//  plus, for one show, Plex's episode list and (when Sonarr manages the show,
//  matched by tvdb id) Sonarr's episodes and episode files.
//
//  Removal is planned here and done by lib/plex-remove/engine.ts:
//    a whole show or movie   the Arr that manages it (deleteFiles + an import
//                            exclusion), or Plex
//    a season, or episodes   Sonarr deletes the episode FILES and unmonitors
//                            those episodes (and the season) so they are not
//                            downloaded again, unless "keep monitored so a
//                            better copy downloads" is ticked; or Plex deletes
//                            them (a single version, when one is chosen)
// =============================================================================

import type { ClearoutService, Gathered, ItemMeta } from '../plex-clearout/service'
import { ClearoutRefusal, blockedBy, planContext, wholeItemPlan, type PlanContext } from '../plex-clearout/service'
import { RULE_LABEL, watcherNames } from '../plex-clearout/logic'
import { OWNER_ACCOUNT, addViews, mergeViews, type ViewMap } from '../plex-clearout/watchers'
import { artRef } from '../plex-art'
import { groupRows, type GroupedRow, type OwnerInfo } from './copies'
import { mapToHost } from '../plex-remove/host-delete'
import { PLEX_NOTE, executePlan, type ItemResult, type Plan, type PlanItem } from '../plex-remove/engine'
import {
  episodeWatch, mapEpisodes, nextUpFor, playsByEpisode, plexEpisodes, seriesByTvdb, showPlays, versionsOf,
  type PlexEpisode, type PlexVersion, type SonarrLink,
} from './logic'

const SLOW = 60_000
const KEY = /^\d{1,10}$/

export interface EpisodeView {
  ratingKey: string; season: number; episode: number; title: string
  sizeBytes: number | null; quality: string; plays: number; viewers: number; lastPlayed: number | null
  /** Watched by anyone: a play in the history, or any account's watched mark. */
  watched: boolean; inProgress: boolean; versions: PlexVersion[]
  /** Who it is next up for, by name: operators and above only (the route takes it out for a viewer). */
  nextUpFor?: string[]
  /** How many people it is next up for: what a viewer gets. */
  nextUpCount: number
  /** Accounts that watched it, and of those how many only by a watched mark. */
  watchers: number; marked: number
  /** Who, by name: operators and above only (the route takes it out for a viewer). */
  watchedBy?: Array<{ name: string; how: 'played' | 'marked' }>
  via: 'sonarr' | 'plex'
  /** Why it cannot be removed (its file could not be confirmed as Sonarr's, Sonarr did not answer), or null. */
  refused: string | null
}
export interface ShowView {
  show: { ratingKey: string; title: string; year: number | null; art: string | null; via: 'sonarr' | 'plex'; keptBy: string | null; sizeBytes: number | null; refused: string | null }
  seasons: Array<{ season: number; title: string; episodes: EpisodeView[] }>
  plexDeletes: boolean | null
}

interface ShowData {
  m: ItemMeta; eps: PlexEpisode[]; links: Map<string, SonarrLink>; seriesId: number | null
  sonarrEpisodes: any[]; views: EpisodeView[]
  /** The whole show cannot be removed, and why (Sonarr did not answer, title-only match). */
  refuse: string | null
}

const SERIES_TTL = 45_000

export class LibraryService {
  constructor(private clearout: ClearoutService) {}
  private get d() { return this.clearout.d }
  private seriesCache: { at: number; list: any[] } | null = null

  /** Sonarr's series list, kept 45 seconds: opening shows one after another must not re-read it each time. */
  private async seriesList(sonarr: { get(p: string, t?: number): Promise<any> }): Promise<any[]> {
    if (this.seriesCache && this.d.now() - this.seriesCache.at < SERIES_TTL) return this.seriesCache.list
    const list = await sonarr.get('/api/v3/series', SLOW)
    if (!Array.isArray(list)) throw new Error('not a list')
    this.seriesCache = { at: this.d.now(), list }
    return list
  }

  /**
   * Every film and show once: the same file in several libraries is one row (with "In: …" chips), and different
   * files for one title are one row listing its copies. File paths only for operators and up.
   */
  private ownerCache: { at: number; info: OwnerInfo } | null = null

  /** Every file Radarr holds and every folder Sonarr holds (45 seconds): what "owned" is judged against. */
  private async owners(): Promise<OwnerInfo> {
    if (this.ownerCache && this.d.now() - this.ownerCache.at < SERIES_TTL) return this.ownerCache.info
    const info: OwnerInfo = { files: new Set(), seriesPaths: [], unreadable: false }
    try {
      const [radarr, sonarr] = await Promise.all([this.d.radarr(), this.d.sonarr()])
      if (radarr) {
        const movies = await radarr.get('/api/v3/movie', SLOW)
        if (!Array.isArray(movies)) throw new Error('not a list')
        for (const mv of movies) if (typeof mv?.movieFile?.path === 'string') info.files.add(mv.movieFile.path)
      }
      if (sonarr) for (const sr of await this.seriesList(sonarr)) if (typeof sr?.path === 'string') info.seriesPaths.push(sr.path.replace(/\/+$/, ''))
    } catch { info.unreadable = true }
    if (!info.unreadable) this.ownerCache = { at: this.d.now(), info }
    return info
  }

  async list(withPaths = true): Promise<{ rows: GroupedRow[]; sections: Gathered['report']['sections']; arr: Gathered['report']['arr']; plexDeletes: boolean | null; historySince: number | null; watchState: Gathered['report']['watchState'] }> {
    const g = await this.clearout.report()
    const ctx = await planContext(this.d)
    const grouped = groupRows(g.library, g.meta, await this.d.option('preferred_folders').catch(() => undefined), await this.owners())
    const rows = withPaths ? grouped : grouped.map(r => ({ ...r, copies: r.copies.map(c => ({ ...c, files: [], folder: null })) }))
    return { rows, sections: g.report.sections, arr: g.report.arr, plexDeletes: ctx.plexDeletes, historySince: g.report.historySince, watchState: g.report.watchState }
  }

  private async showData(ratingKey: string): Promise<{ g: Gathered; s: ShowData }> {
    if (!KEY.test(ratingKey)) throw new ClearoutRefusal('That is not a show.', 404, 'not_found')
    const g = await this.clearout.report()
    const m = g.meta.get(`show:${ratingKey}`)
    if (!m) throw new ClearoutRefusal('That show is not in Plex any more.', 404, 'not_found')
    const plex = await this.d.plex()
    if (!plex) throw new ClearoutRefusal('Plex is not set.', 409, 'plex_not_set')
    const leaves = await plex.get(`/library/metadata/${ratingKey}/allLeaves`, SLOW)
    const eps = plexEpisodes(leaves)
    // Watched marks per episode: the owner's from this same read, everyone else's with their own tokens.
    const ownerViews: ViewMap = new Map()
    addViews(ownerViews, leaves?.MediaContainer?.Metadata ?? [], OWNER_ACCOUNT)
    const views = mergeViews(await this.clearout.watchers.episodes(plex, ratingKey).catch(() => new Map()), ownerViews)
    // Sonarr only for a show it manages by id (never by title), and only for episodes whose files it confirms.
    let seriesId: number | null = null
    let links = new Map<string, SonarrLink>()
    let refusedEps = new Map<string, string>()
    let sonarrEpisodes: any[] = []
    let refuse = m.refuse
    if (!refuse && m.managed?.service === 'sonarr') {
      const sonarr = await this.d.sonarr()
      const NO = "Sonarr didn't answer, try again."
      if (!sonarr) refuse = 'Sonarr is not set up any more.'
      else {
        try {
          const series = (await this.seriesList(sonarr)).find(x => x?.id === m.managed!.arrId) ?? seriesByTvdb(this.seriesCache?.list ?? [], m.tvdbId)
          if (!series) refuse = 'Sonarr no longer has this show. Read the library again.'
          else {
            seriesId = series.id
            const [e, f] = await Promise.all([
              sonarr.get(`/api/v3/episode?seriesId=${series.id}`, SLOW),
              sonarr.get(`/api/v3/episodefile?seriesId=${series.id}`, SLOW),
            ])
            if (!Array.isArray(e) || !Array.isArray(f)) refuse = NO
            else {
              sonarrEpisodes = e
              const mapped = mapEpisodes(eps, e, f)
              links = mapped.links
              refusedEps = mapped.refused
            }
          }
        } catch { refuse = NO }
      }
    }
    const rows = showPlays(g.plays, ratingKey, m.item.title)
    const plays = playsByEpisode(eps, rows)
    const next = nextUpFor(eps, rows, g.names, this.d.now(), 14, views)
    const epViews: EpisodeView[] = eps.map(e => {
      const p = plays.get(e.ratingKey)
      const l = links.get(e.ratingKey)
      const w = episodeWatch(p, views.get(e.ratingKey))
      return {
        ratingKey: e.ratingKey, season: e.season, episode: e.episode, title: e.title,
        sizeBytes: l?.fileSize ?? e.sizeBytes, quality: l?.quality ? `${l.quality}${e.versions[0] ? ` · ${e.versions[0].label.split(' · ').pop()}` : ''}` : e.quality,
        plays: p?.plays ?? 0, viewers: p?.viewers.size ?? 0, lastPlayed: w.lastPlayed,
        watchers: w.watchers, marked: w.marked, watchedBy: watcherNames(w.who, g.names),
        watched: w.watched, inProgress: e.inProgress || w.inProgress, nextUpFor: next.get(e.ratingKey) ?? [], nextUpCount: next.get(e.ratingKey)?.length ?? 0,
        versions: e.versions, via: m.managed ? 'sonarr' : 'plex',
        // A show Sonarr manages: an episode it cannot confirm is refused, never handed to Plex.
        refused: refuse ?? (m.managed ? (l?.fileId ? null : refusedEps.get(e.ratingKey) ?? 'Sonarr has no file for it, so it is left alone.') : null),
      }
    })
    return { g, s: { m, eps, links, seriesId, sonarrEpisodes, views: epViews, refuse } }
  }

  async show(ratingKey: string): Promise<ShowView> {
    const { s } = await this.showData(ratingKey)
    const ctx = await planContext(this.d)
    const seasons = new Map<number, EpisodeView[]>()
    for (const v of s.views) seasons.set(v.season, [...(seasons.get(v.season) ?? []), v])
    return {
      show: {
        ratingKey, title: s.m.item.title, year: s.m.item.year, art: artRef(s.m.item.thumb),
        via: s.m.managed ? 'sonarr' : 'plex', keptBy: s.m.keptBy ? RULE_LABEL[s.m.keptBy] : null, sizeBytes: s.m.item.sizeBytes, refused: s.refuse,
      },
      seasons: [...seasons.entries()].sort((a, b) => a[0] - b[0]).map(([season, episodes]) => ({ season, title: season === 0 ? 'Specials' : `Season ${season}`, episodes })),
      plexDeletes: ctx.plexDeletes,
    }
  }

  /** What would go, which way, how big, and who it would upset. Changes nothing. */
  async preview(body: any, owner: string): Promise<Plan & { versions?: PlexVersion[] }> {
    const kind = body?.kind
    if (kind === 'copies') return this.copiesPreview(body?.copies, owner)
    const rk = String(body?.ratingKey ?? '')
    if (!KEY.test(rk)) throw new ClearoutRefusal('Choose something to remove first.')
    const keepMonitored = body?.keepMonitored === true
    const ctx = await planContext(this.d)
    const g = await this.clearout.report()

    if (kind === 'copy') return this.clearout.previews.put(owner, [await this.copyItem(rk, String(body?.filePath ?? ''), ctx, g)], [], 'library')

    if (kind === 'movie' || kind === 'show') {
      const m = g.meta.get(`${kind}:${rk}`)
      if (!m) throw new ClearoutRefusal('That is not in Plex any more.', 404, 'not_found')
      if (kind === 'movie') {
        const plex = await this.d.plex()
        const versions = plex ? versionsOf((await plex.get(`/library/metadata/${rk}`, SLOW).catch(() => null))?.MediaContainer?.Metadata?.[0]) : []
        const mediaId = typeof body?.mediaId === 'string' ? body.mediaId : null
        if (mediaId) {
          // One version goes through Plex, so never for a film an Arr manages (or might).
          if (m.refuse) throw new ClearoutRefusal(m.refuse)
          if (m.managed) throw new ClearoutRefusal('Radarr manages this film, and a single version can only be removed through Plex. Remove the whole film, or the version in Radarr.')
          const v = versions.find(x => x.mediaId === mediaId)
          if (!v) throw new ClearoutRefusal('That version is not in Plex any more.')
          if (versions.length < 2) throw new ClearoutRefusal('This film has one version: remove the whole film instead.')
          const item: PlanItem = {
            id: `movie:${rk}:media:${mediaId}`, title: `${m.item.title}${m.item.year ? ` (${m.item.year})` : ''}: ${v.label}`, via: 'plex',
            step: { kind: 'plex-media', ratingKey: rk, mediaId, expect: { type: 'movie', title: m.item.title } }, files: v.files.map(path => ({ path, sizeBytes: null })), sizeBytes: v.sizeBytes ?? 0,
            note: `Only this version. ${PLEX_NOTE}`, warnings: [], keptBy: m.keptBy ? RULE_LABEL[m.keptBy] : null,
            blocked: blockedBy(ctx, [rk], 'plex'), plex: { keys: [rk], section: m.item.section, folder: m.folder },
          }
          return { ...this.clearout.previews.put(owner, [item], [], 'library'), versions }
        }
        const it = await wholeItemPlan(m, { ...g, protectedArr: new Set() }, ctx, this.d, m.item.sizeBytes)
        if ('skip' in it) return { ...this.clearout.previews.put(owner, [], [{ id: `movie:${rk}`, reason: it.skip }], 'library'), versions }
        it.warnings.push(...sharedWarning(g, m))
        return { ...this.clearout.previews.put(owner, [it], [], 'library'), versions: versions.length > 1 ? versions : undefined }
      }
      // A whole show: same as Clear-out, plus who is part-way through it.
      const { s } = await this.showData(rk)
      const it = await wholeItemPlan(m, { ...g, protectedArr: new Set() }, ctx, this.d, m.item.sizeBytes)
      if ('skip' in it) return this.clearout.previews.put(owner, [], [{ id: `show:${rk}`, reason: it.skip }], 'library')
      it.warnings = [...warningsFor(s.views), ...sharedWarning(g, m)]
      it.plex.keys = [rk, ...new Set(s.eps.flatMap(e => [e.ratingKey, e.seasonKey ?? '']).filter(Boolean))]
      return this.clearout.previews.put(owner, [it], [], 'library')
    }

    if (kind !== 'season' && kind !== 'episodes') throw new ClearoutRefusal('Choose a show, a season, episodes or a movie.')
    const { s } = await this.showData(rk)
    const m = s.m
    const keptBy = m.keptBy ? RULE_LABEL[m.keptBy] : null
    let chosen: EpisodeView[]
    let season: number | null = null
    if (kind === 'season') {
      season = Number(body?.season)
      if (!Number.isInteger(season) || season < 0) throw new ClearoutRefusal('Choose a season.')
      chosen = s.views.filter(v => v.season === season)
      if (!chosen.length) throw new ClearoutRefusal('That season has no episodes in Plex.')
    } else {
      const want = new Set((Array.isArray(body?.episodes) ? body.episodes : []).map(String))
      if (!want.size) throw new ClearoutRefusal('Tick at least one episode first.')
      if (want.size > 500) throw new ClearoutRefusal('At most 500 episodes at a time.')
      chosen = s.views.filter(v => want.has(v.ratingKey))
      if (!chosen.length) throw new ClearoutRefusal('Those episodes are not in Plex any more.')
    }
    const mediaIds: Record<string, string> = body?.mediaIds && typeof body.mediaIds === 'object' ? body.mediaIds : {}
    const items: PlanItem[] = []
    const skipped: Plan['skipped'] = []
    if (s.refuse) return this.clearout.previews.put(owner, [], [{ id: `show:${rk}`, reason: s.refuse }], 'library')
    if (m.managed && Object.keys(mediaIds).length) throw new ClearoutRefusal('Sonarr manages this show, and a single version can only be removed through Plex. Remove the episode, or the version in Sonarr.')
    // Episodes Sonarr manages but whose files it could not confirm are refused, never handed to Plex.
    const refusedNow = chosen.filter(v => v.refused)
    if (kind === 'season' && refusedNow.length) {
      return this.clearout.previews.put(owner, [], [{ id: `season:${rk}:${season}`, reason: `${refusedNow.length} episode(s) in this season cannot be matched to Sonarr's files (${refusedNow[0].refused}), so the season is left alone. Remove the others one by one.` }], 'library')
    }
    for (const v of refusedNow) skipped.push({ id: `episode:${v.ratingKey}`, reason: `S${v.season}E${v.episode}: ${v.refused}` })
    chosen = chosen.filter(v => !v.refused)
    const label = (v: EpisodeView) => `${m.item.title} S${v.season}E${v.episode}`
    const keysOf = (v: EpisodeView) => [rk, v.ratingKey, s.eps.find(e => e.ratingKey === v.ratingKey)?.seasonKey ?? ''].filter(Boolean)

    // Through Sonarr: one item per episode FILE (a double episode is one file), with every episode it holds.
    const sonarrChosen = m.managed ? chosen : []
    const plexChosen = m.managed ? [] : chosen
    if (sonarrChosen.length && !s.seriesId) throw new ClearoutRefusal("Sonarr didn't answer, try again.")
    if (s.seriesId && sonarrChosen.length) {
      const byFile = new Map<number, EpisodeView[]>()
      for (const v of sonarrChosen) { const f = s.links.get(v.ratingKey)!.fileId!; byFile.set(f, [...(byFile.get(f) ?? []), v]) }
      const fileIds = [...byFile.keys()]
      // Every Sonarr episode those files hold, not only the ticked ones, is unmonitored with them.
      const episodeIds = s.sonarrEpisodes.filter(e => fileIds.includes(Number(e?.episodeFileId))).map(e => Number(e.id))
      if (kind === 'season') for (const v of chosen) { const l = s.links.get(v.ratingKey); if (l && !episodeIds.includes(l.episodeId)) episodeIds.push(l.episodeId) }
      const files = fileIds.map(f => { const l = [...s.links.values()].find(x => x.fileId === f)!; return { path: l.filePath ?? '(file)', sizeBytes: l.fileSize } })
      const extra: string[] = []
      // Every Plex episode that one of these files holds counts for "is it being watched", not only the ticked one.
      const inFiles = s.eps.filter(e => { const l = s.links.get(e.ratingKey); return !!l?.fileId && fileIds.includes(l.fileId) })
      const keys = [...new Set([...sonarrChosen.flatMap(keysOf), ...inFiles.flatMap(e => [e.ratingKey, e.seasonKey ?? ''])].filter(Boolean))]
      for (const f of fileIds) {
        const holds = s.sonarrEpisodes.filter(e => Number(e?.episodeFileId) === f)
        if (holds.length > 1) extra.push(`One file holds ${holds.map(e => `S${e.seasonNumber}E${e.episodeNumber}`).join(' and ')}: all of them go.`)
      }
      items.push({
        id: kind === 'season' ? `season:${rk}:${season}:sonarr` : `episodes:${rk}:sonarr:${fileIds.join(',')}`.slice(0, 200),
        title: kind === 'season' ? `${m.item.title}: ${season === 0 ? 'Specials' : `Season ${season}`}` : sonarrChosen.length === 1 ? label(sonarrChosen[0]) : `${m.item.title}: ${sonarrChosen.length} episodes`,
        via: 'sonarr',
        step: { kind: 'arr-files', seriesId: s.seriesId, fileIds, episodeIds, unmonitor: !keepMonitored, season: kind === 'season' && !keepMonitored ? season : null },
        files, sizeBytes: files.reduce((a, f) => a + (f.sizeBytes ?? 0), 0),
        note: keepMonitored
          ? 'Files deleted in Sonarr. The episodes stay monitored, so Sonarr may download a better copy.'
          : `Files deleted in Sonarr, and ${kind === 'season' ? 'the season and its episodes are' : 'these episodes are'} set to unmonitored so they are not downloaded again.`,
        warnings: [...warningsFor(sonarrChosen), ...extra], keptBy,
        blocked: blockedBy(ctx, keys, 'sonarr'),
        plex: { keys, section: m.item.section, folder: m.folder },
      })
    }
    // Through Plex: the whole season when nothing in it is Sonarr's, else each episode (or one chosen version).
    if (plexChosen.length) {
      const seasonKey = kind === 'season' ? s.eps.find(e => e.season === season)?.seasonKey ?? null : null
      if (seasonKey && KEY.test(seasonKey)) {
        const files = plexChosen.flatMap(v => v.versions.flatMap(x => x.files.map(path => ({ path, sizeBytes: null as number | null }))))
        items.push({
          id: `season:${rk}:${season}:plex`, title: `${m.item.title}: ${season === 0 ? 'Specials' : `Season ${season}`}`, via: 'plex',
          step: { kind: 'plex-item', ratingKey: seasonKey, expect: {
            type: 'season', title: s.eps.find(e => e.seasonKey === seasonKey)?.seasonTitle ?? '',
            // Re-listed just before deleting: a season that gained episodes since this preview is refused.
            children: s.eps.filter(e => e.seasonKey === seasonKey).map(e => e.ratingKey),
          } }, files, sizeBytes: plexChosen.reduce((a, v) => a + (v.sizeBytes ?? 0), 0),
          note: PLEX_NOTE, warnings: warningsFor(plexChosen), keptBy,
          blocked: blockedBy(ctx, [rk, seasonKey, ...plexChosen.map(v => v.ratingKey)], 'plex'),
          plex: { keys: [rk, seasonKey, ...plexChosen.map(v => v.ratingKey)], section: m.item.section, folder: m.folder },
        })
      } else {
        for (const v of plexChosen) {
          const mid = mediaIds[v.ratingKey]
          const ver = mid ? v.versions.find(x => x.mediaId === mid) : undefined
          if (mid && (!ver || v.versions.length < 2)) throw new ClearoutRefusal(`${label(v)}: that version is not in Plex, or it is the only one.`)
          items.push({
            id: `episode:${v.ratingKey}${ver ? `:media:${ver.mediaId}` : ''}`, title: `${label(v)}${ver ? `: ${ver.label}` : ''}`, via: 'plex',
            step: ver
              ? { kind: 'plex-media', ratingKey: v.ratingKey, mediaId: ver.mediaId, expect: { type: 'episode', title: s.eps.find(e => e.ratingKey === v.ratingKey)?.rawTitle ?? '' } }
              : { kind: 'plex-item', ratingKey: v.ratingKey, expect: { type: 'episode', title: s.eps.find(e => e.ratingKey === v.ratingKey)?.rawTitle ?? '' } },
            files: (ver ? [ver] : v.versions).flatMap(x => x.files.map(path => ({ path, sizeBytes: x.files.length === 1 ? x.sizeBytes : null }))),
            sizeBytes: ver?.sizeBytes ?? v.sizeBytes ?? 0,
            note: ver ? `Only this version. ${PLEX_NOTE}` : PLEX_NOTE, warnings: warningsFor([v]), keptBy,
            blocked: blockedBy(ctx, keysOf(v), 'plex'),
            plex: { keys: keysOf(v), section: m.item.section, folder: m.folder },
          })
        }
      }
    }
    return this.clearout.previews.put(owner, items, skipped, 'library')
  }

  /** Several copies at once (the "Review duplicates" list): one plan, one confirmation, each item checked on its own. */
  private async copiesPreview(list: unknown, owner: string): Promise<Plan> {
    if (!Array.isArray(list) || !list.length) throw new ClearoutRefusal('Tick at least one copy first.')
    if (list.length > 200) throw new ClearoutRefusal('At most 200 copies at a time.')
    const ctx = await planContext(this.d)
    const g = await this.clearout.report()
    const items: PlanItem[] = []
    const skipped: Plan['skipped'] = []
    const seen = new Set<string>()
    for (const c of list) {
      const rk = String(c?.ratingKey ?? ''), filePath = String(c?.filePath ?? '')
      if (!KEY.test(rk) || seen.has(`${rk}|${filePath}`)) continue
      seen.add(`${rk}|${filePath}`)
      try { items.push(await this.copyItem(rk, filePath, ctx, g)) } catch (e) {
        if (!(e instanceof ClearoutRefusal)) throw e
        skipped.push({ id: `copy:${rk}`, reason: e.message })
      }
    }
    return this.clearout.previews.put(owner, items, skipped, 'library')
  }

  /**
   * One copy of a film that exists as several, as a plan item. Rules, all checked here and again by the server
   * before it deletes: another copy that is suggested to keep still exists; the copy is not the one to keep and
   * neither Radarr nor Sonarr has that file or folder; it is one plain file inside a configured media folder.
   * The delete is by path on the media server, never through Plex.
   */
  private async copyItem(rk: string, filePath: string, ctx: PlanContext, g: Gathered): Promise<PlanItem> {
    const m = g.meta.get(`movie:${rk}`)
    if (!m) throw new ClearoutRefusal('That film is not in Plex any more. Read the library again.', 404, 'not_found')
    const group = groupRows(g.library.filter(r => r.kind === 'movie'), g.meta, await this.d.option('preferred_folders').catch(() => undefined), await this.owners())
      .find(r => r.duplicate && r.copies.some(c => c.ratingKey === rk))
    const copy = group?.copies.find(c => c.ratingKey === rk)
    if (!group || !copy) throw new ClearoutRefusal(`${m.item.title}: this film has no other copy any more, so nothing is removed. Read the library again.`)
    if (copy.files.length !== 1 || copy.files[0] !== filePath) throw new ClearoutRefusal(`${m.item.title}: that file is not this copy’s file any more. Read the library again.`)
    if (!copy.removable) throw new ClearoutRefusal(`${m.item.title}: ${copy.why ?? 'this copy cannot be removed.'}`)
    const keep = group.copies.find(c => c.keep)
    if (!keep || keep === copy || keep.files.length !== 1) throw new ClearoutRefusal(`${m.item.title}: there is no single copy to keep, so nothing is removed.`)
    const title = `${m.item.title}${m.item.year ? ` (${m.item.year})` : ''}`
    const where = copy.libraries.map(l => l.title).join(', ')
    const keys = [...new Set([...copy.libraries.map(l => l.ratingKey), rk, ...keep.libraries.map(l => l.ratingKey)])]
    const warnings = [`Kept: ${keep.files[0]}.`]
    if (copy.preferred) warnings.push('This copy is in a folder you marked preferred.')
    if (copy.libraries.length > 1) warnings.push(`The same file is in ${copy.libraries.length} libraries (${where}): it goes from all of them.`)
    const node = (await this.d.option('delete_node').catch(() => undefined))?.trim() ?? ''
    const roots = await this.d.option('delete_roots').catch(() => undefined)
    const a = mapToHost(filePath, roots), b = mapToHost(keep.files[0], roots)
    const unset = !node || !/^[A-Za-z0-9._-]{1,64}$/.test(node) || !a || !b || a.root !== b.root
      ? `HyperProx cannot reach this file yet. In this plug-in’s settings set the server that holds the media and the media folders (Plex path = server path), both copies under one folder. Meanwhile remove it by hand: ${filePath}` : null
    return {
      id: `copy:${rk}:${filePath}`.slice(0, 200), title: `${title}: the copy in ${where}`, via: 'host',
      step: { kind: 'host-file', node, root: a?.root ?? '', hostPath: a?.host ?? '', keepHostPath: b?.host ?? '' },
      files: [{ path: filePath, sizeBytes: copy.sizeBytes }], sizeBytes: copy.sizeBytes ?? 0,
      note: `Only this file is deleted, on ${node || 'the server'}, and only if the kept copy is still there. Radarr and Sonarr do not own it. Plex is asked to look at its folder again.`,
      warnings, keptBy: null,
      blocked: unset ?? blockedBy(ctx, keys, 'radarr'),
      plex: { keys, section: copy.libraries[0].section, folder: m.folder },
    }
  }

  async remove(previewId: unknown, owner: string, by = owner, admin = true): Promise<{ preview: Plan; results: ItemResult[]; rescanned: number }> {
    const p = this.clearout.previews.take(previewId, owner, 'library')
    // Deleting a duplicate file on the server is administrators only, even if the plan was made before a demotion.
    if (!admin && p.items.some(i => i.step.kind === 'host-file')) throw new ClearoutRefusal('Removing a copy needs the administrator role.', 403, 'forbidden')
    const out = await executePlan(p, { plex: this.d.plex, sonarr: this.d.sonarr, radarr: this.d.radarr, audit: this.d.audit, hostDelete: this.d.hostDelete }, by)
    this.clearout.invalidate()
    return { preview: p, ...out }
  }
}

/** The Arr entry also covers another item in Plex: removing it there removes both. */
function sharedWarning(g: Gathered, m: ItemMeta): string[] {
  if (!m.managed) return []
  const others = [...g.meta.values()].filter(x => x !== m && x.managed?.service === m.managed!.service && x.managed.arrId === m.managed!.arrId)
  return others.length ? [`${m.managed.service === 'sonarr' ? 'Sonarr' : 'Radarr'}'s entry also covers ${others.map(o => o.item.title).slice(0, 3).join(', ')} in Plex: it goes too.`] : []
}

/** Next up for someone, or partly watched: said in the preview, never blocking. */
export function warningsFor(views: EpisodeView[]): string[] {
  const out: string[] = []
  for (const v of views) {
    if (v.nextUpFor?.length) out.push(`S${v.season}E${v.episode} is next up for ${v.nextUpFor.join(', ')}.`)
    if (v.inProgress) out.push(`S${v.season}E${v.episode} is partly watched.`)
  }
  return out.slice(0, 20)
}

export type { PlanContext }
