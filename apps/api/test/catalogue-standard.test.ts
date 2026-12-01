// The Catalogue standard: which of the seven points apply to which recipe, backup mode and job choice against a fake Proxmox,
// the checks, the fixes (audited first, read back after), the plan the install shows, the install's optional steps, the app
// checks and their alert rule, and the route gates.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { CATALOGUE, findRecipe } from '../src/lib/catalogue'
import { applicability, MEDIA_RECIPES, NOT_APPLICABLE, POINTS } from '../src/lib/catalogue-standard/points'
import { applyBackup, jobCommentFor, modeFor, planBackup, removeFromOwnJobs, isBackedUp, type PveLike } from '../src/lib/catalogue-standard/backup'
import { checkStandard, libraryMounts, summarise, type GuestRef, type StandardDeps } from '../src/lib/catalogue-standard/check'
import { fixPoint, FixRefusal, type FixDeps } from '../src/lib/catalogue-standard/fix'
import { checkChoices, DEFAULT_CHOICES, planStandard } from '../src/lib/catalogue-standard/plan'
import { runStandardSteps, standardSteps, type StepLike } from '../src/lib/catalogue-standard/steps'
import { addCheck, checkFor, ensureRules, exposition, probe, readChecks, removeCheck, RULES_YAML, runProbes } from '../src/lib/catalogue-standard/monitor'
import { ipFromConfig } from '../src/lib/catalogue-standard/guest'
import { requiredRole, needsConfirm } from '../src/lib/roles'
import { MemoryWizardStore, setWizardStore } from '../src/lib/catalogue-store'

// ── A fake Proxmox that keeps backup jobs ───────────────────────────────────

function fakePve(cfg: Record<string, any>, jobs: any[] = []) {
  const state = { jobs: jobs.map(j => ({ ...j })), calls: [] as string[], covered: new Set<number>(), storages: [{ storage: 'backups', content: 'backup,iso' }] }
  const pve: PveLike = {
    async fetchStrict(p: string, method = 'GET', body?: string) {
      state.calls.push(`${method} ${p}`)
      const form = body ? Object.fromEntries(new URLSearchParams(body)) : {}
      if (p === '/cluster/backup' && method === 'GET') return state.jobs as any
      if (p === '/cluster/backup' && method === 'POST') { state.jobs.push({ id: `backup-${state.jobs.length + 1}`, ...form }); return null as any }
      const m = /^\/cluster\/backup\/([^/]+)$/.exec(p)
      if (m && method === 'PUT') { Object.assign(state.jobs.find(j => j.id === m[1])!, form); return null as any }
      if (m && method === 'DELETE') { state.jobs = state.jobs.filter(j => j.id !== m[1]); return null as any }
      if (p === '/cluster/backup-info/not-backed-up') {
        const listed = new Set(state.jobs.flatMap(j => String(j.vmid ?? '').split(',').filter(Boolean).map(Number)))
        return [...[101, 102, 103, 150]].filter(v => !listed.has(v)).map(vmid => ({ vmid })) as any
      }
      if (p === '/storage') return state.storages as any
      if (/\/config$/.test(p)) return cfg as any
      throw new Error(`unexpected ${method} ${p}`)
    },
  }
  return { pve, state }
}

const lxcCfg = { net0: 'name=eth0,bridge=vmbr0,ip=192.168.2.150/24,gw=192.168.2.1', rootfs: 'titan-nvme:vm-150-disk-0,size=8G' }

test('applicability: a point that does not apply always says why, and only the rules the table names are skipped', () => {
  for (const r of CATALOGUE) {
    const a = applicability(r, r.info?.plugin ?? null)
    for (const p of POINTS) {
      if (!a[p].applies) assert.ok(a[p].reason && a[p].reason!.length > 10, `${r.id}/${p} has no reason`)
    }
    assert.equal(a.plugin.applies, Boolean(r.info?.plugin), `${r.id}: plug-in applies exactly when one exists`)
    assert.equal(a.media.applies, MEDIA_RECIPES.has(r.id) && !NOT_APPLICABLE[r.id]?.media, `${r.id}: media`)
  }
  for (const id of Object.keys(NOT_APPLICABLE)) assert.ok(findRecipe(id), `NOT_APPLICABLE names ${id}, which is not a recipe`)
  for (const id of MEDIA_RECIPES) assert.ok(findRecipe(id), `MEDIA_RECIPES names ${id}, which is not a recipe`)
})

test('backup mode: a container with a bind mount is paused, a machine with a device is stopped, the rest are snapshots', () => {
  assert.equal(modeFor('lxc', lxcCfg).mode, 'snapshot')
  assert.equal(modeFor('lxc', { ...lxcCfg, mp0: '/mnt/media,mp=/media' }).mode, 'suspend')
  assert.equal(modeFor('lxc', { ...lxcCfg, mp0: 'titan-nvme:vm-150-disk-1,mp=/data,size=4G' }).mode, 'snapshot', 'a storage volume is not a bind mount')
  assert.equal(modeFor('qemu', { scsi0: 'x' }).mode, 'snapshot')
  assert.equal(modeFor('qemu', { hostpci0: '0000:01:00' }).mode, 'stop')
  assert.equal(modeFor('qemu', { usb0: 'host=1' }).mode, 'stop')
})

test('backup: makes its own job when none exists, adds to it afterwards, never touches a job the person made', async () => {
  const mine = { id: 'person-1', vmid: '101,102', mode: 'snapshot', comment: 'nightly', storage: 'pbs', schedule: '02:00' }
  const { pve, state } = fakePve(lxcCfg, [mine])
  assert.equal(await isBackedUp(pve, 150), false)
  const plan = await planBackup(pve, 150, 'lxc', 'n1')
  assert.equal(plan.action, 'create'); assert.equal(plan.storage, 'pbs', 'the storage an existing job already uses')
  assert.match(plan.summary, /snapshot/)
  assert.equal(state.calls.filter(c => c.startsWith('POST') || c.startsWith('PUT')).length, 0, 'a plan changes nothing')
  await applyBackup(pve, 150, 'lxc', 'n1')
  assert.equal(state.jobs.length, 2)
  assert.equal(state.jobs[1].comment, jobCommentFor('snapshot')); assert.equal(state.jobs[1].vmid, '150')
  assert.equal(state.jobs[0].vmid, '101,102', 'the person\'s own job is untouched')
  assert.equal(await isBackedUp(pve, 150), true)
  // A second guest joins the job HyperProx made.
  const second = fakePve(lxcCfg, state.jobs)
  const p2 = await planBackup(second.pve, 151, 'lxc', 'n1')
  assert.equal(p2.action, 'add')
  await applyBackup(second.pve, 151, 'lxc', 'n1')
  assert.equal(second.state.jobs[1].vmid, '150,151')
  assert.equal(second.state.jobs[0].vmid, '101,102')
})

test('backup: a bind-mounted container goes in a suspend job; a template and a missing storage are refused', async () => {
  const bind = fakePve({ ...lxcCfg, mp0: '/mnt/media,mp=/media' })
  await applyBackup(bind.pve, 150, 'lxc', 'n1')
  assert.equal(bind.state.jobs[0].mode, 'suspend'); assert.equal(bind.state.jobs[0].comment, jobCommentFor('suspend'))
  assert.equal((await planBackup(fakePve({ ...lxcCfg, template: '1' }).pve, 150, 'lxc', 'n1')).errors.length, 1)
  const none = fakePve(lxcCfg); none.state.storages = []
  assert.match((await planBackup(none.pve, 150, 'lxc', 'n1')).errors[0], /No storage/)
})

test('backup: an "all guests" job is never edited, and a guest leaves only the jobs HyperProx made', async () => {
  const { pve, state } = fakePve(lxcCfg, [{ id: 'all-1', all: 1, comment: jobCommentFor('snapshot') }, { id: 'p', vmid: '150,160', comment: 'mine' }])
  await applyBackup(pve, 150, 'lxc', 'n1')
  assert.equal(state.jobs.length, 3, 'a made job, not an edit of the "all" one')
  assert.equal(state.jobs[1].vmid, '150,160', 'the person\'s job still lists both')
  assert.deepEqual(await removeFromOwnJobs(pve, 150), ['backup-3'])
  assert.equal(state.jobs.length, 2, 'the job with no guest left is deleted, so no dead id stays in /cluster/backup')
  assert.equal(state.jobs[1].vmid, '150,160')
})

// ── Checks ──────────────────────────────────────────────────────────────────

const g: GuestRef = { vmid: 150, node: 'n1', type: 'lxc', ip: '192.168.2.150', hostname: 'app' }
function deps(over: Partial<StandardDeps> = {}, cfg: Record<string, any> = lxcCfg, jobs: any[] = []): StandardDeps & { state: ReturnType<typeof fakePve>['state'] } {
  const f = fakePve(cfg, jobs)
  return {
    pve: f.pve, state: f.state,
    address: async () => null, vault: async () => false, monitored: async () => false,
    policy: () => ({ state: 'missing', detail: 'not in the policy', canFix: true }), pluginConnected: async () => false, ...over,
  }
}
const by = (rows: Awaited<ReturnType<typeof checkStandard>>) => Object.fromEntries(rows.map(r => [r.id, r]))

test('check: a bare Grafana is missing five points and every missing one that can be set up says so', async () => {
  const r = by(await checkStandard(findRecipe('grafana')!, g, deps()))
  assert.equal(r.address.state, 'missing'); assert.equal(r.address.fix?.needs, 'name')
  assert.equal(r.vault.state, 'missing'); assert.equal(r.vault.fix?.kind, 'link')
  assert.equal(r.backup.state, 'missing'); assert.equal(r.backup.fix?.kind, 'action')
  assert.equal(r.monitoring.state, 'missing'); assert.equal(r.updates.state, 'missing')
  assert.equal(r.plugin.state, 'na', 'Grafana has no plug-in'); assert.equal(r.media.state, 'na')
  assert.ok(Object.values(r).every(x => x.state !== 'na' || x.detail.length > 10))
})

test('check: everything in place reads ok; an unreadable thing is unknown, never ok', async () => {
  const good = deps({ address: async () => ({ domains: ['g.example.test'], url: 'https://g.example.test' }), vault: async () => true, monitored: async () => true,
    policy: () => ({ state: 'ok', detail: 'under it', canFix: false }) }, lxcCfg, [{ id: 'x', vmid: '101,102,103,150', comment: 'mine' }])
  const rows = await checkStandard(findRecipe('grafana')!, g, good)
  assert.deepEqual(summarise(rows), { ok: 5, applies: 5, missing: 0, unknown: 0 })
  const locked = deps({ vault: async () => null, address: async () => undefined })
  const r = by(await checkStandard(findRecipe('grafana')!, g, locked))
  assert.equal(r.vault.state, 'unknown'); assert.equal(r.address.state, 'unknown')
  const boom = deps({ monitored: async () => { throw new Error('db down') } })
  assert.equal(by(await checkStandard(findRecipe('grafana')!, g, boom)).monitoring.state, 'unknown')
})

test('check: the accelerator is optional, none by default, and a device in the config is seen; it is never counted against an app', async () => {
  const none = await checkStandard(findRecipe('jellyfin')!, g, deps())
  const a = by(none).accelerator
  assert.equal(a.state, 'missing'); assert.equal(a.optional, true); assert.equal(a.fix?.kind, 'link')
  assert.match(a.detail, /default/)
  assert.equal(summarise(none).applies, summarise(none.filter(r => r.id !== 'accelerator')).applies, 'not counted')
  const withGpu = by(await checkStandard(findRecipe('jellyfin')!, g, deps({}, { ...lxcCfg, dev0: '/dev/dri/renderD128,gid=104' })))
  assert.equal(withGpu.accelerator.state, 'ok')
  assert.equal(by(await checkStandard(findRecipe('grafana')!, g, deps())).accelerator.state, 'na')
  assert.equal(by(await checkStandard(findRecipe('ollama')!, g, deps())).accelerator.state, 'missing')
})

test('check: a media app needs a mounted library; a plug-in that exists is checked', async () => {
  const bare = by(await checkStandard(findRecipe('jellyfin')!, g, deps()))
  assert.equal(bare.media.state, 'missing'); assert.equal(bare.media.fix?.kind, 'link')
  assert.equal(bare.plugin.state, 'missing', 'Jellyfin has a plug-in')
  const withMount = by(await checkStandard(findRecipe('jellyfin')!, g, deps({}, { ...lxcCfg, mp0: '/mnt/media/movies,mp=/media/movies' })))
  assert.equal(withMount.media.state, 'ok'); assert.match(withMount.media.detail, /\/media\/movies/)
  assert.deepEqual(libraryMounts({ mp0: '/a,mp=/x', mp1: 'vol:disk,mp=/y', rootfs: 'z' }), ['/x'])
  const plug = by(await checkStandard(findRecipe('nextcloud')!, g, deps()))
  assert.equal(plug.plugin.state, 'missing'); assert.equal(plug.plugin.fix?.kind, 'action')
  assert.equal(by(await checkStandard(findRecipe('nextcloud')!, g, deps({ pluginConnected: async () => true }))).plugin.state, 'ok')
})

test('check: websites and proxies say why the points that cannot apply do not', async () => {
  const r = by(await checkStandard(findRecipe('nginx')!, g, deps()))
  assert.equal(r.address.state, 'na'); assert.match(r.address.detail, /front door/)
  assert.equal(r.vault.state, 'na')
  const wp = by(await checkStandard(findRecipe('static-site')!, g, deps()))
  assert.equal(wp.vault.state, 'na'); assert.equal(wp.plugin.state, 'na')
})

// ── Fixes ───────────────────────────────────────────────────────────────────

function fixDeps(over: Partial<FixDeps> = {}, cfg = lxcCfg, jobs: any[] = []) {
  const log: string[] = []
  const base = deps({}, cfg, jobs)
  let monitored = false, policy = false, saved = false
  const d: FixDeps & { state: typeof base.state; log: string[] } = {
    ...base, log, by: 'alice', monitored: async () => monitored,
    policy: () => policy ? { state: 'ok', detail: 'in', canFix: false } : { state: 'missing', detail: 'not in', canFix: true },
    audit: async (a, r) => { log.push(`audit ${a} ${r}`) },
    policyFix: async () => { log.push('policy'); policy = true; return 'Put it in the policy.' },
    connectPlugins: async () => { log.push('connect') },
    ensureRules: async () => { log.push('rules'); return 'The rule is in place.' },
    publish: async () => { log.push('publish'); return 'named' },
    saveLogin: async (_r, _g, l) => { log.push(`login ${l.user}`); saved = true },
    ...over,
  }
  const real = d.monitored; d.monitored = async v => { monitored = (await readChecks()).some(c => c.vmid === v); return real(v) }
  return d
}

test('fix: audited before it writes, applied, then read back with the same check', async () => {
  setWizardStore(new MemoryWizardStore())
  const d = fixDeps()
  const out = await fixPoint('backup', g, findRecipe('grafana')!, d)
  assert.match(out, /read back/)
  assert.match(d.log[0], /^audit catalogue\.standard\.backup ct\/150$/)
  assert.equal(d.state.jobs.length, 1)
  const m = await fixPoint('monitoring', g, findRecipe('grafana')!, d)
  assert.match(m, /checked every minute/)
  assert.deepEqual((await readChecks()).map(c => c.url), ['http://192.168.2.150:3000/api/health'])
  await fixPoint('updates', g, findRecipe('grafana')!, d)
  assert.ok(d.log.includes('policy'))
})

test('fix: when the audit trail is down nothing is written; when the read-back fails the fix says so', async () => {
  setWizardStore(new MemoryWizardStore())
  const down = fixDeps({ audit: async () => { throw new Error('audit down') } })
  await assert.rejects(fixPoint('backup', g, findRecipe('grafana')!, down), /audit down/)
  assert.equal(down.state.jobs.length, 0)
  const liar = fixDeps({ policyFix: async () => 'Said it did.' })
  await assert.rejects(fixPoint('updates', g, findRecipe('grafana')!, liar), /But reading it back: not in/)
})

test('fix: refuses what does not apply, what holds already is a no-op, and a point with no fix is refused', async () => {
  setWizardStore(new MemoryWizardStore())
  const d = fixDeps()
  await assert.rejects(fixPoint('plugin', g, findRecipe('grafana')!, d), (e: any) => e instanceof FixRefusal && /does not apply/.test(e.message))
  await assert.rejects(fixPoint('vault', g, findRecipe('grafana')!, d), /Give the user name/)
  await assert.rejects(fixPoint('media', g, findRecipe('jellyfin')!, d), /not something HyperProx can set up/)
  const noFix = fixDeps({ policy: () => ({ state: 'missing', detail: 'The update policy excludes this guest.', canFix: false }) })
  await assert.rejects(fixPoint('updates', g, findRecipe('grafana')!, noFix), /excludes this guest/)
  const had = fixDeps({ monitored: async () => true })
  assert.match(await fixPoint('monitoring', g, findRecipe('grafana')!, { ...had, monitored: async () => true }), /already holds/)
  assert.equal(had.log.length, 0, 'nothing audited, nothing done')
})

test('fix: a login made on first open is kept in the vault when the person gives it, and never written into the audit', async () => {
  setWizardStore(new MemoryWizardStore())
  let kept = false
  const d = fixDeps({ vault: async () => kept, saveLogin: async () => { kept = true } })
  const nc = findRecipe('nextcloud')!
  const row = (await checkStandard(nc, g, d)).find(r => r.id === 'vault')!
  assert.equal(row.fix?.needs, 'login')
  await assert.rejects(fixPoint('vault', g, nc, d, { user: 'me' }), /Give the user name/)
  assert.match(await fixPoint('vault', g, nc, d, { user: 'me', password: 'pw-1234' }), /in the vault/)
  assert.doesNotMatch(JSON.stringify(d.log), /pw-1234/)
})

test('fix: the address needs a zone and a proxy, and goes through the publish code once', async () => {
  setWizardStore(new MemoryWizardStore())
  let named = false
  const d = fixDeps({ address: async () => named ? { domains: ['a.example.test'], url: 'https://a.example.test' } : null, publish: async () => { named = true; return 'ok' } })
  await assert.rejects(fixPoint('address', g, findRecipe('grafana')!, d, {}), /Pick a domain/)
  assert.equal(await fixPoint('address', g, findRecipe('grafana')!, d, { zone: 'example.test', name: 'a', instanceId: 'p1' }), 'ok')
})

// ── The install's plan and steps ─────────────────────────────────────────────

test('plan: every point is listed with what the install does; switching a step off makes it "later"', () => {
  const on = planStandard(findRecipe('grafana')!, { publish: true, mediaFolders: false }, DEFAULT_CHOICES)
  assert.deepEqual(on.map(i => i.id), [...POINTS])
  assert.deepEqual(on.map(i => i.state), ['will', 'will', 'will', 'will', 'will', 'na', 'na', 'na'])
  const off = planStandard(findRecipe('grafana')!, { publish: false, mediaFolders: false }, { ...DEFAULT_CHOICES, backup: false })
  assert.equal(off.find(i => i.id === 'address')!.state, 'later'); assert.equal(off.find(i => i.id === 'backup')!.state, 'later')
  const nc = planStandard(findRecipe('nextcloud')!, { publish: false, mediaFolders: false }, DEFAULT_CHOICES)
  assert.equal(nc.find(i => i.id === 'vault')!.state, 'later', 'a first account made by the person is not in the vault yet')
  const jf = planStandard(findRecipe('jellyfin')!, { publish: false, mediaFolders: true }, DEFAULT_CHOICES)
  assert.equal(jf.find(i => i.id === 'media')!.state, 'will')
  const arr = planStandard(findRecipe('arr-stack')!, { publish: false, mediaFolders: false }, DEFAULT_CHOICES)
  assert.match(arr.find(i => i.id === 'backup')!.detail, /bind mount/)
})

test('plan: switches come only from booleans', () => {
  assert.deepEqual(checkChoices(undefined), DEFAULT_CHOICES)
  assert.deepEqual(checkChoices({ backup: false, monitoring: 'no', extra: true }), { ...DEFAULT_CHOICES, backup: false })
  assert.deepEqual(checkChoices('x'), DEFAULT_CHOICES)
})

test('steps: the chosen points run in order; one that fails is reported and the rest still run', async () => {
  setWizardStore(new MemoryWizardStore())
  const recipe = findRecipe('nextcloud')!
  const steps = standardSteps(recipe, DEFAULT_CHOICES) as StepLike[]
  assert.deepEqual(steps.map(s => s.id), ['std-updates', 'std-monitoring', 'std-backup', 'std-plugin'])
  const d = fixDeps({ policyFix: async () => { throw new Error('policy file is broken') } })
  await runStandardSteps(recipe, g, DEFAULT_CHOICES, steps, d)
  assert.deepEqual(steps.map(s => s.status), ['failed', 'done', 'done', 'failed'])
  assert.match(steps[0].detail!, /policy file is broken.*Catalogue page/)
  const none = standardSteps(recipe, { ...DEFAULT_CHOICES, backup: false, monitoring: false })
  assert.deepEqual(none.map(s => s.id), ['std-updates', 'std-plugin'])
  assert.deepEqual(standardSteps(findRecipe('grafana')!, DEFAULT_CHOICES).map(s => s.id), ['std-updates', 'std-monitoring', 'std-backup'], 'no plug-in, no step')
})

// ── App checks ──────────────────────────────────────────────────────────────

test('monitoring: a check is kept, probed, published as a gauge and dropped; the alert rule file is the one the code holds', async () => {
  setWizardStore(new MemoryWizardStore())
  const srv = http.createServer((req, res) => { res.statusCode = req.url === '/ok' ? 200 : 503; res.end('x') })
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r))
  const port = (srv.address() as any).port
  const r = { id: 'x', name: 'App', port, healthPath: '/ok', expectStatus: [200] }
  const c = checkFor(r, { vmid: 150, ip: '127.0.0.1', hostname: 'app' }, 'alice')
  assert.equal(c.url, `http://127.0.0.1:${port}/ok`)
  await addCheck(c); await addCheck({ ...checkFor({ ...r, healthPath: '/down' }, { vmid: 151, ip: '127.0.0.1' }, 'alice') })
  assert.deepEqual((await readChecks()).map(x => x.vmid), [150, 151])
  assert.equal((await probe(c)).up, true)
  await runProbes()
  const text = await exposition()
  assert.match(text, /hyperprox_app_up\{app="App \(app\)",vmid="150",recipe="x"\} 1/)
  assert.match(text, /vmid="151".* 0/)
  assert.equal((await probe({ ...c, kind: 'tcp', url: `127.0.0.1:${port}` })).up, true)
  assert.equal((await probe({ ...c, kind: 'tcp', url: '127.0.0.1:1' })).up, false)
  assert.equal(await removeCheck(150), true); assert.equal(await removeCheck(150), false)
  srv.close()
  const shipped = fs.readFileSync(path.join(__dirname, '../../../config/prometheus/rules/apps.yml'), 'utf8')
  assert.equal(shipped, RULES_YAML, 'config/prometheus/rules/apps.yml and the code must say the same')
})

test('monitoring: the rule file is written only when missing, and Prometheus is asked to load it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hp-rules-'))
  let reloads = 0
  assert.match(await ensureRules(async () => { reloads++ }, dir), /Added the apps\.yml/)
  assert.equal(fs.readFileSync(path.join(dir, 'apps.yml'), 'utf8'), RULES_YAML)
  fs.writeFileSync(path.join(dir, 'apps.yml'), '# edited by hand\n')
  assert.match(await ensureRules(async () => { reloads++ }, dir), /in place/)
  assert.equal(fs.readFileSync(path.join(dir, 'apps.yml'), 'utf8'), '# edited by hand\n', 'a rule file somebody changed is left alone')
  assert.equal(reloads, 2)
})

test('guest address: a fixed address is read from the config, DHCP is not', () => {
  assert.equal(ipFromConfig('lxc', lxcCfg), '192.168.2.150')
  assert.equal(ipFromConfig('lxc', { net0: 'name=eth0,bridge=vmbr0,ip=dhcp' }), null)
  assert.equal(ipFromConfig('qemu', { ipconfig0: 'ip=10.0.0.5/24,gw=10.0.0.1' }), '10.0.0.5')
  assert.equal(ipFromConfig('qemu', {}), null)
})

// ── Gates ───────────────────────────────────────────────────────────────────

test('gates: every standard route is admin, and a fix is confirmed on the page', () => {
  for (const [m, p] of [['GET', '/api/catalogue/standard/recipes'], ['GET', '/api/catalogue/standard/guest/150'], ['POST', '/api/catalogue/standard/plan'],
    ['POST', '/api/catalogue/standard/guest/150/describe'], ['POST', '/api/catalogue/standard/guest/150/fix']] as const) {
    assert.equal(requiredRole(m, p), 'admin', `${m} ${p}`)
  }
  assert.equal(needsConfirm('POST', '/api/catalogue/standard/guest/150/fix'), true)
  assert.equal(needsConfirm('GET', '/api/catalogue/standard/guest/150'), false)
})

// ── As steps of a real install (the fake cluster the wizard tests use) ───────

import { applyPreview, previewInstall } from '../src/lib/catalogue-installer'
import { FakePve, deps as wizardDeps, INPUT, settled } from './fakes/catalogue-pve'

test('install: the plan lists the seven points, and the finished job runs the steps the plan left on', async () => {
  setWizardStore(new MemoryWizardStore())
  const f = new FakePve()
  const log: string[] = []
  const fx = fixDeps({ audit: async (a: string) => { log.push(a) }, address: async () => null })
  const d = wizardDeps(f, { standard: () => ({ ...fx, pve: fx.pve }) as any })
  const r = await previewInstall(INPUT({ standard: { backup: false } } as any), 'a@example.com', d)
  assert.ok(r.preview, r.errors.join(' '))
  assert.deepEqual(r.standard!.map(i => i.id), [...POINTS])
  assert.equal(r.standard!.find(i => i.id === 'backup')!.state, 'later', 'switched off in the plan')
  assert.equal(r.standard!.find(i => i.id === 'monitoring')!.state, 'will')
  assert.deepEqual(r.preview!.plan.standard, { ...DEFAULT_CHOICES, backup: false })
  const job = await settled((await applyPreview(r.preview!.id, 'a@example.com', d)).jobId)
  assert.equal(job.status, 'completed', job.error)
  const std = job.steps.filter(s => s.id.startsWith('std-'))
  assert.deepEqual(std.map(s => s.id), ['std-updates', 'std-monitoring'], 'uptime-kuma has no plug-in and backup was switched off')
  assert.ok(std.every(s => s.status === 'done'), JSON.stringify(std))
  assert.ok(log.includes('catalogue.standard.monitoring'))
})

test('install: a failing standard step never fails the install and says it can be set up later', async () => {
  setWizardStore(new MemoryWizardStore())
  const f = new FakePve()
  const fx = fixDeps({ policyFix: async () => { throw new Error('policy file is broken') } })
  const d = wizardDeps(f, { standard: () => fx as any })
  const r = await previewInstall(INPUT(), 'a@example.com', d)
  const job = await settled((await applyPreview(r.preview!.id, 'a@example.com', d)).jobId)
  assert.equal(job.status, 'completed')
  assert.equal(job.steps.find(s => s.id === 'std-updates')!.status, 'failed')
  assert.match(job.steps.find(s => s.id === 'std-updates')!.detail!, /Catalogue page/)
})

import { trustDomainScript } from '../src/lib/catalogue-standard/deps'
import { hostEnv } from '../src/lib/install-script'

test('nextcloud: its own address and public name are trusted at install; the occ script is safe for a name and refuses anything else', () => {
  const r = findRecipe('nextcloud')!
  assert.deepEqual(hostEnv(r, { ip: '192.0.2.50' }), { NEXTCLOUD_TRUSTED_DOMAINS: '192.0.2.50' }, 'port 80 is not part of the Host header')
  assert.deepEqual(hostEnv(r, { ip: '192.0.2.50', domain: 'cloud.example.test' }), { NEXTCLOUD_TRUSTED_DOMAINS: '192.0.2.50 cloud.example.test' }, 'space separated')
  assert.match(r.install.kind === 'compose' ? r.install.compose : '', /NEXTCLOUD_TRUSTED_DOMAINS=\$\{NEXTCLOUD_TRUSTED_DOMAINS:\?/)
  const s = trustDomainScript(150, 'cloud.example.test')
  assert.match(s, /config:system:set trusted_domains '"\$n"' --value=cloud\.example\.test/)
  assert.match(s, /@@trusted/)
  for (const bad of ["a'; rm -rf /; '", 'a b', 'A.example.test', '$(id).test', '']) assert.throws(() => trustDomainScript(150, bad), /not a domain name/)
})

test('plan: a picked graphics card is shown as done by the install, not as an optional later step', () => {
  const jf = findRecipe('jellyfin')!
  const none = planStandard(jf, { publish: false, mediaFolders: false }, DEFAULT_CHOICES).find(i => i.id === 'accelerator')!
  const chosen = planStandard(jf, { publish: false, mediaFolders: false, accelerator: true }, DEFAULT_CHOICES).find(i => i.id === 'accelerator')!
  assert.equal(none.state, 'later')
  assert.equal(chosen.state, 'will')
  assert.match(chosen.detail, /passed to the guest/)
})
test('plan: picked media folders show the library point as done and the backup note says it is paused', () => {
  const jf = findRecipe('jellyfin')!
  const items = planStandard(jf, { publish: false, mediaFolders: true, bindMounts: true }, DEFAULT_CHOICES)
  assert.equal(items.find(i => i.id === 'media')!.state, 'will')
  assert.match(items.find(i => i.id === 'backup')!.detail, /bind mount/)
})
