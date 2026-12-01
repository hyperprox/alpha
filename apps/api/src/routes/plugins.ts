import { createHash, timingSafeEqual } from 'node:crypto'
// =============================================================================
//  HyperProx — Plug-in routes
// =============================================================================

import { plainFailure } from '../lib/failure'
import { FastifyPluginAsync } from 'fastify'
import { PLUGINS, findPlugin } from '../plugins'
import { PLUGIN_IDEAS, repoSlug } from '../lib/plugin-wishlist'
import { sharedServiceScan, pluginFindings } from '../lib/service-scan'
import { homeAssistantDetail }  from './ha-control'
import {
  PLUGIN_CATEGORY, describeSettings, getSettings, missingSettings, pluginConfigured, pluginNeeds, runPlugin, runPluginDetail,
  runPluginMetrics, renderExposition, saveSettings,
  type PluginMetric,
  runPluginRescueScan, runPluginRescueRun, PluginSettingsError, PluginNotConfigured,
} from '../lib/plugin-host'
import { siteMetricsExposition } from '../lib/site-metrics'
import { exposition as appChecksExposition } from '../lib/catalogue-standard/monitor'
import { apiTokenStore } from '../lib/api-tokens'
import { sendFailure, sendRefusal } from '../lib/failure'
import { deleteProviderCredentials } from '../lib/credentials'
import { auditOrThrow } from '../lib/audit'
import { rememberDismissed } from '../lib/auto-connect'
import { StaleCache } from '../lib/stale-cache'
import { onLock } from '../lib/vault/state'
import { actorOf, actorWords } from '../lib/http/request-actor'
import { PluginDisconnectRefusal, disconnectPlugin } from '../lib/plugin-disconnect'

export function metricsTokenMatches(offered: string, expected: string): boolean {
  if (!offered || !expected) return false
  return timingSafeEqual(createHash('sha256').update(offered).digest(), createHash('sha256').update(expected).digest())
}

export const pluginRoutes: FastifyPluginAsync = async (fastify) => {

  // Prometheus scrape target. Sits outside the session cookie because a scraper
  // has no session — it authenticates with METRICS_TOKEN as a bearer token, set
  // in .env. With no token configured the endpoint refuses rather than exposing
  // device names and viewing habits to anything that can reach the port.
  fastify.get('/metrics', async (req, reply) => {
    const expected = process.env.METRICS_TOKEN
    if (!expected) {
      return reply.status(503).type('text/plain')
        .send('# METRICS_TOKEN is not set in .env, so this endpoint is disabled.\n')
    }
    const offered = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
    // Compared as SHA-256 digests in constant time: equal lengths, and no timing hint about how much matched.
    if (!metricsTokenMatches(offered, expected)) return reply.status(401).type('text/plain').send('# unauthorised\n')

    const samples: Array<{ plugin: string; metric: PluginMetric }> = []
    const up: Record<string, boolean> = {}

    // One failing plug-in must not blank the whole scrape — it reports up=0 and
    // the others still publish.
    await Promise.all(PLUGINS.map(async p => {
      if (!p.metrics) return
      try {
        const rows = await runPluginMetrics(p)
        rows.forEach(metric => samples.push({ plugin: p.manifest.id, metric }))
        up[p.manifest.id] = true
      } catch (e) {
        // A plug-in that is not set up (never, or disconnected) is not scraped at all: no "down" line for it.
        if (e instanceof PluginNotConfigured) return
        up[p.manifest.id] = false
      }
    }))

    // Websites (lib/site-metrics): up, visitors, requests, p95 and certificate days, labelled by site name only.
    return reply.type('text/plain; version=0.0.4').send(renderExposition(samples, up) + await siteMetricsExposition() + await appChecksExposition())
  })


  // Gallery listing. Never returns a secret — only whether one is stored.
  fastify.get('/', async (_req, reply) => {
    try {
      const rows = await Promise.all(PLUGINS.map(async p => {
        const stored  = await getSettings(p.manifest.id)
        const missing = missingSettings(p.manifest, stored)
        return {
          ...p.manifest,
          hasDetail:  typeof p.detail === 'function',
          settings:   await describeSettings(p.manifest),
          configured: await pluginConfigured(p, stored),
          missing,
          needs:      pluginNeeds(p, missing),
        }
      }))
      return { success: true, data: rows }
    } catch (e: any) {
      return sendFailure(reply.request, reply, e)
    }
  })

  // Find services already running on the cluster. Read-only: every probe is an
  // unauthenticated GET against a port a known service answers on, and nothing
  // is written until the user applies a finding.
  fastify.get<{ Querystring: { refresh?: string } }>('/discover', async (req, reply) => {
    try {
      // The shared scan (lib/service-scan.ts): the same probes and the same result the Catalogue's "already
      // here" reads. Scan asks afresh unless the caller says a recent answer will do.
      const r = await sharedServiceScan().result(req.query?.refresh !== '0')
      const findings = pluginFindings(r.findings)
      fastify.log.info({ found: findings.length }, '[plugin] discovery scan')
      return { success: true, data: findings }
    } catch (e: any) {
      return sendFailure(reply.request, reply, e)
    }
  })

  /**
   * GET /wishlist — plug-ins that do not exist yet, and how to ask for one.
   *
   * Served rather than hard-coded in the page so the list has one home. A
   * catalogue kept in the README is a catalogue that drifts, which is exactly
   * how two shipped plug-ins ended up missing from it.
   */
  /**
   * GET /:id/stuck — downloads that are complete and cannot be filed.
   *
   * A preview, not an action: it reports how many files could be mapped and
   * names the ones that could not, so the decision is informed before anything
   * touches the library.
   */
  fastify.get<{ Params: { id: string } }>('/:id/stuck', async (req, reply) => {
    const plugin = findPlugin(req.params.id)
    if (!plugin) return reply.status(404).send({ success: false, error: 'No such plug-in' })
    if (!plugin.rescueScan) return reply.send({ success: true, data: [] })
    // Not set up is a normal state, not a 502: nothing to scan yet.
    if (!(await pluginConfigured(plugin, await getSettings(plugin.manifest.id)))) return reply.send({ success: true, data: [], configured: false })
    try {
      return reply.send({ success: true, data: await runPluginRescueScan(plugin) })
    } catch (e: any) {
      return sendFailure(reply.request, reply, e)
    }
  })

  /** POST /:id/stuck/:downloadId — map by filename and import. */
  fastify.post<{ Params: { id: string; downloadId: string } }>(
    '/:id/stuck/:downloadId', async (req, reply) => {
      const plugin = findPlugin(req.params.id)
      if (!plugin) return reply.status(404).send({ success: false, error: 'No such plug-in' })
      try {
        const message = await runPluginRescueRun(plugin, req.params.downloadId)
        fastify.log.info({ plugin: plugin.manifest.id, downloadId: req.params.downloadId },
                         '[plugin] rescued a blocked import')
        return reply.send({ success: true, data: { message } })
      } catch (e: any) {
        return reply.status(400).send({ success: false, error: e.message })
      }
    })

  fastify.get('/wishlist', async (_req, reply) => {
    const built = new Set(PLUGINS.map(p => p.manifest.name.toLowerCase()))
    return reply.send({
      success: true,
      data: {
        repo:  repoSlug(),
        ideas: PLUGIN_IDEAS.filter(i => !built.has(i.name.toLowerCase())),
        built: PLUGINS.map(p => ({
          id: p.manifest.id, name: p.manifest.name,
          description: p.manifest.description, icon: p.manifest.icon,
        })),
      },
    })
  })

  fastify.put<{ Params: { id: string }; Body: Record<string, string> }>(
    '/:id/settings',
    async (req, reply) => {
      const plugin = findPlugin(req.params.id)
      if (!plugin) return reply.status(404).send({ success: false, error: 'No such plug-in' })
      // Home Assistant's address and token belong to its houses, which check where an address may point
      // and need the token again when it moves: /api/plugins/home-assistant/instances.
      const body = req.body ?? {}
      if (plugin.manifest.id === 'home-assistant' && ['url', 'token'].some(k => body[k] !== undefined && body[k] !== '')) {
        return reply.status(400).send({ success: false, code: 'use_instances', error: 'Set the Home Assistant address and token on the Home Assistant page (Settings for that house), not here.' })
      }
      // An API token an owner let save plug-in settings without the master password (lib/gate.ts): the save is
      // audited first, and refused if the audit entry cannot be written. Setting names only, never a value.
      const grant = req.apiToken && req.tokenPluginSettings?.kind === 'settings' && req.tokenPluginSettings.pluginId === plugin.manifest.id ? req.tokenPluginSettings : undefined
      if (req.apiToken && grant) {
        const keys = plugin.manifest.settings.map(s => s.key).filter(k => typeof body[k] === 'string' && body[k] !== '')
        try {
          await apiTokenStore().audit('plugin.settings.save', plugin.manifest.id, {
            via: `token ${req.apiToken.name}, without reconfirm`, tokenId: req.apiToken.id, grantedBy: grant.grantedBy, keys,
          })
        } catch (e: any) {
          fastify.log.warn({ plugin: plugin.manifest.id, err: e?.message }, '[plugin] settings save refused: audit write failed')
          return reply.status(503).send({ success: false, code: 'audit_unavailable', error: 'The audit log could not be written, so this save was not made.' })
        }
      }
      try {
        await saveSettings(plugin.manifest, body)
        fastify.log.info({ plugin: plugin.manifest.id, ...(grant ? { via: `token ${req.apiToken!.name}, without reconfirm` } : {}) }, '[plugin] settings saved')
        return { success: true }
      } catch (e: any) {
        if (e instanceof PluginSettingsError) return reply.status(400).send({ success: false, code: 'credential_required', error: e.message })
        if (e?.name === 'TokenVaultWriteError') return reply.status(403).send({ success: false, code: 'token_forbidden', error: e.message })
        return sendFailure(reply.request, reply, e)
      }
    },
  )

  // Disconnect: forget every setting and the vault item, remember each address as dismissed so auto-connect does not
  // put it back, and stop reading it (dashboard, metrics). A person's decision: never an API token's. Re-confirmed.
  fastify.delete<{ Params: { id: string } }>('/:id/settings', async (req, reply) => {
    const plugin = findPlugin(req.params.id)
    if (!plugin) return reply.status(404).send({ success: false, error: 'No such plug-in' })
    if (req.apiToken) return sendRefusal(reply, 403, 'token_forbidden', 'API tokens cannot disconnect plug-ins.')
    try {
      const r = await disconnectPlugin(plugin.manifest, actorWords(actorOf(req)), {
        settings: getSettings,
        forgetAll: id => deleteProviderCredentials(PLUGIN_CATEGORY, id),
        dismiss: rememberDismissed,
        audit: auditOrThrow,
      })
      fastify.log.info({ plugin: plugin.manifest.id, settings: r.forgot.length }, '[plugin] disconnected')
      return { success: true, data: r }
    } catch (e: any) {
      if (e instanceof PluginDisconnectRefusal) return sendRefusal(reply, e.status, e.code, e.message)
      if (e?.name === 'VaultLockedError') throw e
      return sendFailure(reply.request, reply, e, `${plugin.manifest.name} was not disconnected. The details are in the log.`)
    }
  })

  // Live data for a card or a tile. A plug-in that cannot reach its device is a
  // normal state, not a server fault — 200 with ok:false, so the card can show
  // the reason instead of the page showing an error.
  // Slow devices never keep a page waiting: the last reading is served at once and refreshed in the background; with
  // nothing kept yet the first read gets 1.8 s, then the card is told it is still being read and asks again.
  const readings = new StaleCache<any>({ freshMs: 10_000, waitMs: 1800 })
  onLock(() => readings.clear())
  const STILL_READING = { ok: false, loading: true, error: 'Reading it now. This fills in by itself.' }

  fastify.get<{ Params: { id: string } }>('/:id/detail', async (req, reply) => {
    const plugin = findPlugin(req.params.id)
    if (!plugin) return reply.status(404).send({ success: false, error: 'No such plug-in' })
    // Home Assistant's detail is house #1's Health view, with its viewer rules (no security devices, no log).
    if (plugin.manifest.id === 'home-assistant') {
      try { return { success: true, data: { ok: true, ...(await homeAssistantDetail(req)) } } }
      catch (e: any) { return { success: true, data: { ok: false, ...plainFailure(e, 'Home Assistant') } } }
    }
    try {
      const r = await readings.get(`detail:${plugin.manifest.id}`, async () => ({ ok: true, ...(await runPluginDetail(plugin)) }))
      return { success: true, data: 'pending' in r ? STILL_READING : r.value }
    } catch (e: any) {
      return { success: true, data: { ok: false, ...plainFailure(e, plugin.manifest.name) } }
    }
  })

  fastify.get<{ Params: { id: string } }>('/:id/data', async (req, reply) => {
    const plugin = findPlugin(req.params.id)
    if (!plugin) return reply.status(404).send({ success: false, error: 'No such plug-in' })
    try {
      const r = await readings.get(`data:${plugin.manifest.id}`, async () => ({ ok: true, ...(await runPlugin(plugin)) }))
      return { success: true, data: 'pending' in r ? STILL_READING : r.value }
    } catch (e: any) {
      return { success: true, data: { ok: false, ...plainFailure(e, plugin.manifest.name) } }
    }
  })
}
