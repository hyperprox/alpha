import 'dotenv/config'
import Fastify from 'fastify'
import cors       from '@fastify/cors'
import helmet     from '@fastify/helmet'
import rateLimit  from '@fastify/rate-limit'
import websocket  from '@fastify/websocket'
import { serverOptions } from './lib/server-options'

import { healthRoute, publicHealthRoute } from './routes/health'
import { proxmoxRoutes }        from './routes/proxmox'
import { proxyService } from './lib/proxy'
import { proxyRoutes }          from './routes/proxy'
import { dnsRoutes }            from './routes/dns'
import { wsRoutes }             from './routes/ws'
import { settingsRoutes }       from './routes/settings'
import { infrastructureRoutes } from './routes/infrastructure'
import { guestConfigRoutes }    from './routes/guest-config'
import { serviceRoutes }         from './routes/services'
import { networkRoutes }         from './routes/network'
import { prometheusRoutes } from './routes/prometheus'
import { storageRoutes }         from './routes/storage'
import { ollamaRoutes }          from './routes/ollama'
import { aiRoutes, operatorWiring } from './routes/ai'
import { makeOperatorRoutes }     from './routes/ai-operator'
import { operatorService, handbookStore } from './lib/ai/operator/production'
import { makeHandbookRoutes }      from './routes/ai-handbook'
import { gpuRoutes }             from './routes/gpu'
import { targetsRoutes }         from './routes/targets'
import { setupChecklistRoutes }  from './routes/setup-checklist'
import { setAuditSink, prismaAuditSink } from './lib/audit'
import { watchTargets }          from './lib/targets'
import { enableGrafanaAdminSync } from './lib/grafana-admin'
import { authRoutes }             from './routes/auth'
import { apiTokenRoutes }         from './routes/api-tokens'
import { secretsRoutes }          from './routes/secrets'
import { userRoutes, joinRoutes }   from './routes/users'
import { terminalRoutes }             from './routes/terminal'
import { pluginRoutes }           from './routes/plugins'
import { PLUGINS }                from './plugins'
import { loadLocalPlugins, registerLocalPlugins } from './lib/local-plugins'
import { haControlRoutes }      from './routes/ha-control'
import { qnapRoutes }           from './routes/qnap'
import { dnsBlockerRoutes }     from './lib/dns-blocker/routes'
import { asusRoutes }           from './routes/asus'
import { plexClearoutRoutes }   from './routes/plex-clearout'
import { plexIdentityRoutes }   from './routes/plex-identity'
import { jellyfinRoutes }       from './routes/jellyfin'
import { mikrotikRoutes }       from './routes/mikrotik'
import { arrUpcomingRoutes }    from './routes/arr-upcoming'
import { arrQueueRoutes }       from './routes/arr-queue'
import { arrGiveUpRoutes }      from './routes/arr-giveup'
import { arrIndexerRoutes }     from './routes/arr-indexers'
import { arrRequestsRoutes }    from './routes/arr-requests'
import { arrTunarrRoutes }      from './routes/arr-tunarr'
import { arrBetterRoutes } from './routes/arr-better'
import { arrVpnRoutes } from './routes/arr-vpn'
import { arrRouterRoutes } from './routes/arr-router'
import { plexSigninRoutes }     from './routes/plex-signin'
import { pbsRoutes }            from './routes/pbs'
import { pbsBackupsRoutes }     from './routes/pbs-backups'
import { nextcloudRoutes }      from './routes/nextcloud'
import { haproxyRoutes }        from './routes/haproxy'
import { k3sRoutes }            from './routes/k3s'
import { homepageRoutes }       from './routes/homepage'
import { webProxyRoutes }       from './routes/webproxy'
import { fwdProxyRoutes }       from './routes/fwdproxy'
import { aptCacheRoutes }       from './routes/aptcache'
import { templatesRoutes }       from './routes/templates'
import { immichRoutes }         from './routes/immich'
import { openWebuiRoutes }      from './routes/openwebui'
import { ollamaRoutes as ollamaPluginRoutes } from './routes/ollama-plugin'
import { pluginGuestRoutes } from './routes/plugin-guest'
import { lldapRoutes }             from './routes/lldap-plugin'
import { autheliaRoutes }          from './routes/authelia-plugin'
import { authentikRoutes }         from './routes/authentik-plugin'
import { ssoPublicRoutes, ssoAdminRoutes } from './routes/sso'
import { autoConnectRoutes } from './routes/auto-connect'
import { removedGuestsRoutes } from './routes/removed-guests'
import { acceptedWarningsRoutes } from './routes/accepted-warnings'
import { auditRoutes } from './routes/audit'
import { catalogueRoutes } from './routes/catalogue'
import { mediaFolderRoutes } from "./routes/media-folders"
import { startProbes as startAppChecks } from './lib/catalogue-standard/monitor'
import { siteRoutes } from './routes/sites'
// Site metrics (lib/site-metrics): routes under /api/site-metrics and the five-minute collector.
import { registerSiteMetrics } from './lib/site-metrics'
import { setWizardStore, PrismaWizardStore } from './lib/catalogue-store'
import { restoreWizardState, runningInstallLabels, setInstallerLogger } from './lib/catalogue-installer'
import { dbJobsSource, registerBusySource, startBusyMirror } from './lib/busy'
import { jobLog, setAppLog } from './lib/log-once'
import { startLatencyLog } from './lib/latency'
import { startCatalogueSync } from './lib/templates/catalogue-sync-prod'
import { terminalWsRoutes }           from './routes/terminal-ws'
import { updatesRoutes, updatesWsRoutes } from './routes/updates'
import { selfUpdateRoutes }     from './routes/self-update'
import { certsRoutes }            from './routes/certs'
import { haRoutes }               from './routes/ha'
import { placementRoutes }        from './routes/placement'
import { notifyRoutes }           from './routes/notify'
import { vaultSettingsRoutes }   from './routes/vault-settings'
import { loadIdleLock }          from './lib/vault/idle-setting'
import { remoteRoutes }           from './routes/remote'
import { vpnRoutes }              from './routes/vpn'
import { monitoringRoutes }       from './routes/monitoring'
import { clusterRoutes }          from './routes/clusters'
import { installClusterContext }  from './lib/clusters/context'
import { setClusterStore, loadClusters } from './lib/clusters/registry'
import { PrismaClusterStore }     from './lib/clusters/store'
import { setJobStore, PrismaJobStore } from './lib/clusters/files'
import { setHomeVerifier }      from './lib/hostkey-verify'
import { verifyHomeHostKeys }   from './lib/setup-checklist'
import { prismaPlugin }         from './plugins/prisma'
import { registerGate }         from './lib/gate'
import { maintenanceHook }      from './lib/maintenance-hook'
import { attachUnlockState, setStateLogger } from './lib/vault/state'
import { installLockAlerts }    from './lib/vault/lock-alert'
import { setApiTokenStore, PrismaApiTokenStore } from './lib/api-tokens'
import { setNotifyService } from './lib/notify'
import { productionNotifyService } from './lib/notify/service'
import { loadSavedPublicUrl } from './lib/notify/public-url'
import { migrationSettled } from './lib/credentials'
import { loadPolicy as loadUpdatesPolicy } from './lib/updates/policy'
import { loadCertsPolicy } from './lib/certs/policy'
import { productionAlertForwarder } from './lib/alerts/forwarder'
import { bootstrapServices } from './lib/services/bootstrap'

const server = Fastify(serverOptions({
  level: process.env.LOG_LEVEL ?? 'info',
  transport: process.env.NODE_ENV !== 'production'
    ? { target: 'pino-pretty', options: { colorize: true } }
    : undefined,
}))

// A promise nobody waited on that failed must not take the API down (Node's default is to exit): it is logged with
// its stack and the API carries on. An uncaught exception leaves the process in an unknown state, so that one is
// logged and the process exits; systemd starts it again.
process.on('unhandledRejection', (reason) => {
  server.log.error({ err: reason }, 'unhandled promise rejection (the API keeps running)')
})
process.on('uncaughtException', (err, origin) => {
  server.log.fatal({ err, origin }, 'uncaught exception: the API is stopping')
  process.exitCode = 1
  // Give the logger a moment to flush, then go.
  setTimeout(() => process.exit(1), 200).unref()
})

async function main() {
  // Code with no logger of its own (the installer, the audit sink, host-key pins) reports through the server's.
  setAppLog(server.log)
  setInstallerLogger(server.log)
  await server.register(helmet, { contentSecurityPolicy: false })
  // No cross-origin access at all: the app is served from the same origin as the API (nginx), so no
  // Access-Control-* header is ever sent and another site's page cannot read an answer.
  await server.register(cors,   { origin: false })
  await server.register(rateLimit, { max: 200, timeWindow: '1 minute' })
  await server.register(websocket)
  await server.register(prismaPlugin)

  // -- Vault gate ---------------------------------------------------------------
  // Replaces the old password guard. Starts locked: every route except /health*
  // and /api/auth/* answers 423 until a vault user signs in. Then 401 without a
  // valid session, 403 below the route's role (lib/roles.ts). There is no
  // switch to turn it off.
  // API tokens (lib/api-tokens.ts) are looked up in the database the rest of the API uses.
  setApiTokenStore(new PrismaApiTokenStore(server.prisma))
  // Credential use (node logins, DNS keys) is audited in the same database: names and outcomes, never values.
  setAuditSink(prismaAuditSink(server.prisma))
  // Grafana's admin password follows the vault (lib/grafana-admin.ts): set on owner/admin sign-in.
  enableGrafanaAdminSync()
  // Proxy instances (lib/proxy): the registry the Proxy page, the wizard and Certificates read through.
  proxyService(server.prisma)
  maintenanceHook(server)   // while deploy.sh switches releases, nothing new is started (lib/maintenance.ts)
  await registerGate(server)
  // -- Clusters (Command center) ------------------------------------------------
  // The registry is read into memory once; a page for a remote cluster names it per request and the rest of
  // that request runs in its context (lib/clusters/context.ts). After the gate, so locked and signed-out
  // requests are already answered. With no remote cluster added, nothing here changes any request.
  setClusterStore(new PrismaClusterStore(server.prisma))
  await loadClusters().catch(e => server.log.error({ err: e?.message }, '[clusters] could not read the cluster list; only the home cluster is available'))
  installClusterContext(server)
  setJobStore(new PrismaJobStore(server.prisma))
  // What deploy.sh and the updater must not restart under (lib/busy.ts): every database-kept job, and in-memory work that registers.
  registerBusySource('database-jobs', dbJobsSource(server.prisma as any))
  registerBusySource('catalogue-installs', runningInstallLabels)
  startBusyMirror(1000, e => server.log.warn({ err: (e as any)?.message }, '[busy] could not refresh the busy markers'))
  // A home node's key learned on first use is verified in the background soon after (lib/hostkey-verify.ts).
  setHomeVerifier(by => verifyHomeHostKeys(by, { onlyIfNeeded: true }))

  // -- Catalogue install wizard: previews, jobs and create marks survive a restart -------------
  // A job that was mid-install is marked interrupted, so its half-made container can be cleaned up.
  setWizardStore(new PrismaWizardStore(server.prisma))
  await restoreWizardState().then(
    r => { if (r.interrupted) server.log.warn({ interrupted: r.interrupted }, 'catalogue installs were interrupted by a restart') },
    e => server.log.error({ err: e }, 'could not restore catalogue install state'))

  // -- Notifications (lib/notify) ---------------------------------------------
  // The one sender: channels under Settings → Notifications, an outbox in Postgres. Installed before the
  // routes so Updates and Certificates publish to it from their first job. The old YAML webhooks are still
  // read (as the legacy fallback) until the first Owner sign-in moves them onto channels.
  const notify = productionNotifyService(server.prisma, {
    updatesUrl: () => loadUpdatesPolicy().policy.webhookUrl,
    certsUrl: () => loadCertsPolicy().policy.alerts.webhookUrl ?? undefined,
  }, m => server.log.info(m), () => migrationSettled())
  setNotifyService(notify)
  void loadIdleLock().catch(e => server.log.warn({ err: e }, 'could not read the saved idle-lock length'))
  void loadSavedPublicUrl().catch(e => server.log.warn({ err: e }, 'could not read the saved HyperProx address for notifications'))
  server.addHook('onClose', async () => notify.stop())
  // Response times per route, summed up in the log once an hour (lib/latency.ts).
  const latency = startLatencyLog(m => server.log.info(m))
  server.addHook('onResponse', async (req, reply) => { latency.record(`${req.method} ${req.routeOptions?.url ?? 'unmatched'}`, reply.elapsedTime) })
  server.addHook('onClose', async () => { latency.flush(); latency.stop() })

  // -- Background services (lib/services/bootstrap.ts) --------------------------
  // Built and started in one place, before the routes that read them: the exclusion list and the compose owners are
  // set before any timer or resumed job can enter a guest; the schedulers that waited for onReady still do.
  bootstrapServices(server, { prisma: server.prisma, log: server.log })

  await server.register(authRoutes,           { prefix: '/api/auth' })
  await server.register(apiTokenRoutes,       { prefix: '/api/auth/tokens' })
  await server.register(secretsRoutes,        { prefix: '/api/secrets' })
  await server.register(userRoutes,           { prefix: '/api/users' })
  await server.register(joinRoutes,           { prefix: '/api/auth/join' })
  await server.register(healthRoute,          { prefix: '/health' })
  await server.register(publicHealthRoute,    { prefix: '/api/health' })
  await server.register(proxmoxRoutes,        { prefix: '/api/proxmox' })
  await server.register(proxyRoutes,          { prefix: '/api/proxy' })
  await server.register(dnsRoutes,            { prefix: '/api/dns' })
  await server.register(settingsRoutes,       { prefix: '/api/settings' })
  await server.register(infrastructureRoutes, { prefix: '/api/infra' })
  await server.register(guestConfigRoutes,    { prefix: '/api/infra/guest-config' })
  await server.register(serviceRoutes,         { prefix: '/api/services' })
  await server.register(networkRoutes,         { prefix: '/api/network' })
  await server.register(storageRoutes,         { prefix: '/api/storage' })
  await server.register(prometheusRoutes)
  await server.register(ollamaRoutes, { prefix: '/api/ai' })
  // The AI operator's tier router: its own prefix, so it is registered before the general AI routes.
  await server.register(makeOperatorRoutes({ service: () => operatorService(server.prisma, operatorWiring(server.prisma)) }), { prefix: '/api/ai/operator' })
  // The handbook the operator reads: playbooks and house rules.
  await server.register(makeHandbookRoutes({ store: () => handbookStore(server.prisma) }), { prefix: '/api/ai/handbook' })
  await server.register(aiRoutes,    { prefix: '/api/ai' })
  await server.register(gpuRoutes,   { prefix: '/api/gpu' })
  await server.register(targetsRoutes, { prefix: '/api/targets' })
  await server.register(setupChecklistRoutes, { prefix: '/api/setup-checklist' })
  await server.register(monitoringRoutes, { prefix: '/api/monitoring' })
  await server.register(clusterRoutes,    { prefix: '/api/clusters' })
  await server.register(terminalRoutes,           { prefix: '/api/terminal' })
  await server.register(pluginRoutes,          { prefix: '/api/plugins' })
  await server.register(haControlRoutes,       { prefix: '/api/plugins/home-assistant' })
  await server.register(qnapRoutes,            { prefix: '/api/plugins/qnap' })
  await server.register(dnsBlockerRoutes('pihole'),  { prefix: '/api/plugins/pihole' })
  await server.register(dnsBlockerRoutes('adguard'), { prefix: '/api/plugins/adguard' })
  await server.register(asusRoutes,            { prefix: '/api/plugins/asus' })
  await server.register(plexClearoutRoutes,    { prefix: '/api/plugins/plex' })
  await server.register(plexIdentityRoutes,    { prefix: '/api/plugins/plex' })
  await server.register(jellyfinRoutes,        { prefix: '/api/plugins/jellyfin' })
  await server.register(mikrotikRoutes,        { prefix: '/api/plugins/mikrotik' })
  await server.register(arrUpcomingRoutes,     { prefix: '/api/plugins/arrstack' })
  await server.register(arrQueueRoutes,        { prefix: '/api/plugins/arrstack' })
  await server.register(arrGiveUpRoutes,       { prefix: '/api/plugins/arrstack' })
  await server.register(arrIndexerRoutes,      { prefix: '/api/plugins/arrstack' })
  await server.register(arrRequestsRoutes,     { prefix: '/api/plugins/arrstack' })
  await server.register(arrTunarrRoutes,       { prefix: '/api/plugins/arrstack' })
  await server.register(arrBetterRoutes,       { prefix: '/api/plugins/arrstack' })
  await server.register(arrVpnRoutes,          { prefix: '/api/plugins/arrstack' })
  await server.register(arrRouterRoutes,       { prefix: '/api/plugins/arrstack' })
  await server.register(plexSigninRoutes,      { prefix: '/api/plugins/plex/signin' })
  await server.register(pbsRoutes,             { prefix: '/api/plugins/pbs' })
  await server.register(pbsBackupsRoutes,      { prefix: '/api/plugins/pbs' })
  await server.register(nextcloudRoutes,       { prefix: '/api/plugins/nextcloud' })
  await server.register(haproxyRoutes,         { prefix: '/api/plugins/haproxy' })
  await server.register(k3sRoutes,             { prefix: '/api/plugins/k3s' })
  await server.register(homepageRoutes,        { prefix: '/api/plugins/homepage' })
  for (const kind of ['nginx', 'caddy', 'envoy'] as const) await server.register(webProxyRoutes(kind), { prefix: `/api/plugins/${kind}` })
  await server.register(fwdProxyRoutes,        { prefix: '/api/plugins/3proxy' })
  await server.register(aptCacheRoutes,        { prefix: '/api/plugins/apt-cacher-ng' })
  await server.register(templatesRoutes,       { prefix: '/api/templates' })
  await server.register(immichRoutes,          { prefix: '/api/plugins/immich' })
  await server.register(openWebuiRoutes,       { prefix: '/api/plugins/openwebui' })
  await server.register(ollamaPluginRoutes,    { prefix: '/api/plugins/ollama' })
  await server.register(pluginGuestRoutes,     { prefix: '/api/plugins' })
  await server.register(lldapRoutes,           { prefix: '/api/plugins/lldap' })
  await server.register(autheliaRoutes,        { prefix: '/api/plugins/authelia' })
  await server.register(authentikRoutes,       { prefix: '/api/plugins/authentik' })
  await server.register(ssoPublicRoutes,       { prefix: '/api/auth/sso' })
  await server.register(ssoAdminRoutes,        { prefix: '/api/sso' })
  await server.register(autoConnectRoutes,     { prefix: '/api/auto-connect' })
  await server.register(removedGuestsRoutes,   { prefix: '/api/removed-guests' })
  await server.register(acceptedWarningsRoutes, { prefix: '/api/accepted-warnings' })
  await server.register(auditRoutes,           { prefix: '/api/audit' })
  // Local plug-ins in the git-ignored apps/api/src/local-plugins (none: nothing is registered but an empty list).
  await registerLocalPlugins(server, loadLocalPlugins(undefined, PLUGINS.map(p => p.manifest.id)))
  await server.register(catalogueRoutes,      { prefix: '/api/catalogue' })
  await server.register(mediaFolderRoutes(),   { prefix: "/api/catalogue" })
  await server.register(siteRoutes,           { prefix: '/api/sites' })
  await registerSiteMetrics(server)
  // The Catalogue standard's app checks (one minute each), published as hyperprox_app_up for Prometheus.
  if (process.env.SITE_METRICS !== 'off') { const stop = startAppChecks(m => server.log.info(m)); server.addHook('onClose', async () => stop()) }
  await server.register(updatesRoutes,        { prefix: '/api/updates' })
  await server.register(updatesWsRoutes,      { prefix: '/ws/updates' })
  await server.register(selfUpdateRoutes,     { prefix: '/api/self-update' })
  await server.register(certsRoutes,          { prefix: '/api/certs' })
  await server.register(haRoutes,             { prefix: '/api/ha' })
  await server.register(placementRoutes,      { prefix: '/api/placement' })
  await server.register(notifyRoutes,         { prefix: '/api/settings/notifications' })
  await server.register(vaultSettingsRoutes,  { prefix: '/api/settings/vault' })
  await server.register(remoteRoutes,         { prefix: '/api/remote' })
  await server.register(vpnRoutes,            { prefix: '/api/vpn' })
  await server.register(wsRoutes,             { prefix: '/ws' })
  // Terminal sockets live under /ws because nginx proxies upgrades only there.
  await server.register(terminalWsRoutes,         { prefix: '/ws/terminal' })

  // Without a keyholder: always start locked, and clear CLI session dirs a previous process left in
  // /dev/shm. With one (VAULT_KEYHOLDER_SOCKET, set by the hyperprox-api drop-in): carry on unlocked if
  // it holds the state, so a deploy does not lock HyperProx. Then alert if a lock happened while down.
  const vaultLog = { info: (m: string) => server.log.info(m), warn: (m: string) => server.log.warn(m) }
  setStateLogger(vaultLog)
  const alerts = installLockAlerts({ log: vaultLog })
  const attached = await attachUnlockState()
  server.log.info(`[vault] unlock state: ${attached.mode}${attached.mode === 'keyholder' ? (attached.reachable ? ', keyholder reachable' : ', keyholder NOT reachable') : ' (a restart locks)'}`)
  // Seeds the lock channel from LOCK_ALERT_* (file only: no vault, no Postgres needed) before the
  // start-up lock alert below, then starts working the outbox.
  await notify.start()
  await alerts.startupCheck()

  // Prometheus alerts become notifications (lib/alerts/forwarder.ts): once when one fires, once when it clears,
  // and a warning if Prometheus stops answering. Needs no vault secret, so it runs while locked too.
  const alertForwarder = productionAlertForwarder(jobLog(server.log))
  alertForwarder.start()
  server.addHook('onClose', async () => alertForwarder.stop())

  // The daily Catalogue sync (lib/templates/catalogue-sync.ts): new and withdrawn templates, noticed without anyone looking.
  const catalogueSync = startCatalogueSync(jobLog(server.log))
  server.addHook('onClose', async () => catalogueSync.stop())

  // Prometheus's node, GPU and Ceph lists keep themselves current: on unlock, then whenever a node joins.
  const stopTargets = watchTargets({ log: jobLog(server.log) })
  server.addHook('onClose', async () => stopTargets())

  // Credentials move into the vault on the first Owner sign-in (lib/credentials.ts seedFromEnv),
  // not here: while locked there is no vault session to write with.

  const port = Number(process.env.PORT ?? 3002)
  // The installer sets API_BIND=127.0.0.1 so only nginx reaches the API; older installs keep listening everywhere.
  await server.listen({ port, host: process.env.API_BIND || '0.0.0.0' })
  server.log.info(`HyperProx API running on port ${port}`)
}

main().catch((err) => { server.log.fatal({ err }, 'the API could not start'); console.error(err); process.exit(1) })
