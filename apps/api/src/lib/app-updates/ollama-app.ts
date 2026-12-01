// =============================================================================
//  HyperProx — App updates: Ollama
//
//  Two ways Ollama is installed, one provider:
//    - its own install script (a binary under /usr/local/bin and a systemd unit named ollama): updated by running the
//      vendor's installer pinned to that exact version (lib/app-updates/upgrade-spec.ts);
//    - the ollama/ollama Docker image in a compose project (HyperProx's own optional local AI is one): the tag in the
//      compose file is swapped (and a digest pin re-pinned), the image pulled and the service recreated, by the shared
//      compose provider (compose-app.ts), which keeps the old image and the old file for a way back.
//  Models live outside the program (the unit's home, or the volume mounted at /root/.ollama) and are not touched. The
//  unit's own drop-ins (the listen address a catalogue install sets) are not touched either.
//
//  Verified after, in both: the program reports the planned version, the service runs steadily on it, the HTTP API inside
//  the guest answers with it, and every model that was installed before still lists.
// =============================================================================

import { createHash } from 'node:crypto'
import type { AppContext, AppInstall, AppIssue, AppRelease, AppStepResult, AppUpdateProvider } from '../plugin-host'
import { compareVersions, isStableVersion, isVersion } from './versions'
import { describeUpgrade, upgradeScript, type UpgradeSpec } from './upgrade-spec'
import { composeProvider, type ComposeAppDef } from './compose-app'

export const OLLAMA_SPEC: UpgradeSpec = { kind: 'vendor-script', url: 'https://ollama.com/install.sh', versionEnv: 'OLLAMA_VERSION', service: 'ollama.service' }
const GITHUB = 'ollama/ollama'

/** The Docker image. Its version label names the Ubuntu release under it, so the label is not trusted; the API is asked instead. */
export const OLLAMA_DOCKER: ComposeAppDef = {
  id: 'ollama', name: 'Ollama',
  services: [{ label: 'Ollama', image: 'ollama/ollama', repo: GITHUB, ignoreVersionLabel: true }],
}
const compose = composeProvider(OLLAMA_DOCKER)
/** Facts of a Docker install carry the container; a script install's carry the binary. */
const isDocker = (i: AppInstall) => typeof (i.facts as { ref?: unknown }).ref === 'string'
const containerId = (i: AppInstall) => String((i.facts as { id?: unknown }).id ?? '')

/** Where the container's API answers from inside the guest: its published port (the image's 11434 when none is read). */
export function parsePublished(out: string): { host: string; port: number } {
  const m = /^(\d{1,3}(?:\.\d{1,3}){3}|\[?[0-9a-f:]*\]?):(\d{2,5})$/m.exec(out.trim().split('\n')[0] ?? '')
  const port = m ? Number(m[2]) : 0
  const host = m && /^\d{1,3}(\.\d{1,3}){3}$/.test(m[1]) && m[1] !== '0.0.0.0' ? m[1] : '127.0.0.1'
  return { host, port: port > 0 && port < 65536 ? port : 11434 }
}
const NOTE_MAX = 4000

// Read-only. Prints HP_* lines; the parser below is the only reader.
export const DETECT_SCRIPT = `
if ! systemctl list-unit-files ollama.service 2>/dev/null | grep -q '^ollama.service'; then echo HP_NOUNIT=1; fi
BIN=$(command -v ollama 2>/dev/null || true)
[ -z "$BIN" ] && [ -x /usr/local/bin/ollama ] && BIN=/usr/local/bin/ollama
[ -z "$BIN" ] && { echo HP_NONE=1; exit 0; }
echo "HP_BIN=$BIN"
echo "HP_VER=$("$BIN" --version 2>&1 | grep -io 'version is [0-9][0-9A-Za-z.+-]*' | head -1 | awk '{print $3}')"
echo "HP_ACTIVE=$(systemctl is-active ollama.service 2>/dev/null | head -1)"
echo "HP_USER=$(systemctl show -p User --value ollama.service 2>/dev/null | head -1)"
H=$(systemctl show -p Environment --value ollama.service 2>/dev/null | tr ' ' '\\n' | sed -n 's/^OLLAMA_HOST=//p' | head -1)
echo "HP_HOST=$H"
`

export interface OllamaFacts { bin: string; port: number; hasUnit: boolean; user: string }

export function parseDetect(out: string): { install: { bin: string; version: string; active: boolean; user: string; port: number; hasUnit: boolean } } | null {
  const get = (k: string) => new RegExp(`^HP_${k}=(.*)$`, 'm').exec(out)?.[1]?.trim() ?? ''
  if (/^HP_NONE=1$/m.test(out)) return null
  const bin = get('BIN')
  const version = get('VER')
  if (!/^\/[A-Za-z0-9._\/+-]{1,200}$/.test(bin) || !isVersion(version)) return null
  const host = get('HOST')
  const m = /:(\d{2,5})$/.exec(host)
  const port = m && Number(m[1]) > 0 && Number(m[1]) < 65536 ? Number(m[1]) : 11434
  return { install: { bin, version, active: get('ACTIVE') === 'active', user: get('USER') || 'root', port, hasUnit: !/^HP_NOUNIT=1$/m.test(out) } }
}

const keyOf = (bin: string) => createHash('sha1').update(`ollama:${bin}`).digest('hex').slice(0, 12)
const facts = (i: AppInstall) => i.facts as unknown as OllamaFacts

/** The newest stable release, and the notes for every release after the installed one. */
export function releaseFrom(rels: unknown, installed: string): AppRelease {
  const byVersion = new Map<string, any>()
  for (const r of Array.isArray(rels) ? rels : []) {
    const v = String(r?.tag_name ?? '').replace(/^v/, '')
    if (isStableVersion(v) && !r.draft && !r.prerelease) byVersion.set(v, r)
  }
  const versions = [...byVersion.keys()].sort((a, b) => compareVersions(b, a))
  const latest = versions[0] ?? null
  if (!latest) return { latest: null, notes: [], isSecurity: false }
  const notes = isVersion(installed)
    ? versions.filter(v => compareVersions(v, installed) > 0).slice(0, 10).map(v => {
      const r = byVersion.get(v)
      return { version: v, url: typeof r.html_url === 'string' && r.html_url.startsWith('https://github.com/') ? r.html_url : undefined, text: String(r.body ?? '').slice(0, NOTE_MAX) }
    })
    : []
  return { latest, notes, isSecurity: false }
}

const apiScript = (port: number, path: string) => `curl -fsS -m 8 http://127.0.0.1:${port}${path} 2>/dev/null`

async function modelNames(ctx: AppContext, port: number): Promise<string[] | null> {
  const r = await ctx.run(apiScript(port, '/api/tags'), { timeoutMs: 20_000 })
  if (r.code !== 0) return null
  try { return (JSON.parse(r.output).models ?? []).map((m: any) => String(m?.name ?? m?.model ?? '')).filter(Boolean) } catch { return null }
}

const script: AppUpdateProvider = {
  id: 'ollama',
  name: 'Ollama',

  async detect(ctx) {
    const r = await ctx.run(DETECT_SCRIPT, { timeoutMs: 30_000 })
    const p = parseDetect(r.output)
    if (!p) return []
    const i = p.install
    return [{
      key: keyOf(i.bin), name: 'Ollama', installed: i.version, location: i.bin, runAs: i.user,
      service: i.hasUnit ? 'ollama.service' : null, running: i.active,
      how: 'The program from the vendor install script, run by the ollama.service unit. Models are kept outside it.',
      facts: { bin: i.bin, port: i.port, hasUnit: i.hasUnit, user: i.user } satisfies OllamaFacts as unknown as Record<string, unknown>,
    }]
  },

  async latest(install, ctx): Promise<AppRelease> {
    return releaseFrom(await ctx.fetchJson(`https://api.github.com/repos/${GITHUB}/releases?per_page=30`), install.installed)
  },

  async preflight(install, target, ctx): Promise<AppIssue[]> {
    const f = facts(install)
    const issues: AppIssue[] = []
    if (!f.hasUnit) issues.push({ message: 'Ollama does not run as a systemd unit named ollama here (it may run in Docker), so HyperProx cannot stop it before updating', blocking: true })
    if (!target) return issues
    const r = await ctx.run(`command -v curl >/dev/null 2>&1 && echo HP_CURL=1
echo "HP_FREE_KB=$(df -Pk /usr/local 2>/dev/null | awk 'NR==2{print $4}')"
echo "HP_LOADED=$(${apiScript(f.port, '/api/ps')} | grep -o '"name"' | wc -l)"`, { timeoutMs: 30_000 })
    if (!/^HP_CURL=1$/m.test(r.output)) issues.push({ message: 'curl is not installed in the guest, which the installer needs', blocking: true })
    const free = Number(/^HP_FREE_KB=(\d+)$/m.exec(r.output)?.[1] ?? NaN)
    if (Number.isFinite(free) && free < 4 * 1024 * 1024) issues.push({ message: `only ${(free / 1024 / 1024).toFixed(1)} GB is free where the program is installed; the installer needs about 4 GB while it works`, blocking: true })
    const loaded = Number(/^HP_LOADED=(\d+)$/m.exec(r.output)?.[1] ?? 0)
    if (loaded > 0) issues.push({ message: `${loaded} model${loaded === 1 ? ' is' : 's are'} loaded in memory now; the restart unloads ${loaded === 1 ? 'it' : 'them'} and anything answering stops for a minute`, blocking: false })
    return issues
  },

  async baseline(install, ctx) {
    return { models: await modelNames(ctx, facts(install).port) }
  },

  async apply(install, version, ctx): Promise<AppStepResult> {
    ctx.log(describeUpgrade(OLLAMA_SPEC, install.installed, version).join('\n'))
    const r = await ctx.run(upgradeScript(OLLAMA_SPEC, version), { timeoutMs: 900_000 })
    const out = r.output.slice(-6000)
    if (r.timedOut) return { ok: false, message: 'the installer did not finish in 15 minutes; ollama.service may be stopped', output: out }
    if (r.code !== 0) return { ok: false, message: (/^(.*)$/m.exec(r.output.trim().split('\n').slice(-1)[0] ?? '')?.[1] ?? 'the install failed').slice(0, 200), output: out }
    return { ok: true, message: `installer finished for ${version}`, output: out }
  },

  async verify(install, version, ctx, baseline): Promise<AppStepResult> {
    const f = facts(install)
    const notes: string[] = []
    const d = parseDetect((await ctx.run(DETECT_SCRIPT, { timeoutMs: 30_000 })).output)
    if (!d) return { ok: false, message: 'the ollama program is not found after the install' }
    if (d.install.version !== version) return { ok: false, message: `the program reports ${d.install.version}, not ${version}` }
    notes.push(`program reports ${version}`)
    // Running, answering, and on the new version, steadily (it must still answer after a pause).
    let apiVersion: string | null = null
    for (let i = 0; i < 20; i++) {
      const r = await ctx.run(`systemctl is-active ollama.service; ${apiScript(f.port, '/api/version')}`, { timeoutMs: 20_000 })
      const [state, ...rest] = r.output.trim().split('\n')
      try { apiVersion = state?.trim() === 'active' ? JSON.parse(rest.join('\n')).version ?? null : null } catch { apiVersion = null }
      if (apiVersion === version) break
      await ctx.sleep(3_000)
    }
    if (apiVersion !== version) return { ok: false, message: `ollama.service does not answer on ${version} (the API says ${apiVersion ?? 'nothing'})` }
    await ctx.sleep(3_000)
    const again = await ctx.run(`systemctl is-active ollama.service; ${apiScript(f.port, '/api/version')}`, { timeoutMs: 20_000 })
    if (!/^active$/m.test(again.output) || !again.output.includes(`"${version}"`)) return { ok: false, message: 'ollama.service stopped answering a few seconds after it came up' }
    notes.push(`the service answers on ${version} and stayed up`)
    const before = (baseline as { models?: string[] | null } | null)?.models
    const after = await modelNames(ctx, f.port)
    if (after === null) return { ok: false, message: 'the API answers but its model list cannot be read' }
    if (before) {
      const lost = before.filter(m => !after.includes(m))
      if (lost.length) return { ok: false, message: `models that were installed no longer list: ${lost.slice(0, 5).join(', ')}` }
      notes.push(`${before.length} installed model${before.length === 1 ? '' : 's'} still listed`)
    }
    return { ok: true, message: `Ollama ${version} verified`, output: notes.join('\n') }
  },

  rollback(_install, snapshot) {
    return snapshot
      ? `Roll the guest back to the snapshot ${snapshot}. Models pulled after the snapshot are gone with it; pull them again. Or run the installer again pinned to the old version.`
      : 'No snapshot was possible. Run the installer again pinned to the old version (curl -fsSL https://ollama.com/install.sh | OLLAMA_VERSION=<old> sh); models are kept either way.'
  },
}

// --- The Docker install: the shared compose provider, plus Ollama's own checks ----------------------------------------

async function dockerEndpoint(ctx: AppContext, id: string): Promise<{ host: string; port: number }> {
  if (!/^[a-f0-9]{12,64}$/.test(id)) return { host: '127.0.0.1', port: 11434 }
  const r = await ctx.run(`docker port ${id} 11434/tcp 2>/dev/null | head -n1`, { timeoutMs: 20_000 })
  return parsePublished(r.output)
}

const curlAt = (e: { host: string; port: number }, path: string) => `curl -fsS -m 8 http://${e.host}:${e.port}${path} 2>/dev/null`

async function dockerModels(ctx: AppContext, e: { host: string; port: number }): Promise<string[] | null> {
  const r = await ctx.run(curlAt(e, '/api/tags'), { timeoutMs: 20_000 })
  if (r.code !== 0) return null
  try { return (JSON.parse(r.output).models ?? []).map((m: any) => String(m?.name ?? m?.model ?? '')).filter(Boolean) } catch { return null }
}

const dockerProvider: AppUpdateProvider = {
  ...compose,
  id: 'ollama',
  name: 'Ollama',

  async preflight(install, target, ctx) {
    const issues = await compose.preflight(install, target, ctx)
    if (!target) return issues
    const e = await dockerEndpoint(ctx, containerId(install))
    const r = await ctx.run(`command -v curl >/dev/null 2>&1 && echo HP_CURL=1\necho "HP_LOADED=$(${curlAt(e, '/api/ps')} | grep -o '"name"' | wc -l)"`, { timeoutMs: 30_000 })
    if (!/^HP_CURL=1$/m.test(r.output)) issues.push({ message: 'curl is not installed in the guest, which HyperProx uses to check Ollama after the update', blocking: true })
    const loaded = Number(/^HP_LOADED=(\d+)$/m.exec(r.output)?.[1] ?? 0)
    if (loaded > 0) issues.push({ message: `${loaded} model${loaded === 1 ? ' is' : 's are'} loaded in memory now; the restart unloads ${loaded === 1 ? 'it' : 'them'} and anything answering stops for a minute`, blocking: false })
    return issues
  },

  async baseline(install, ctx) {
    const base = (await compose.baseline?.(install, ctx)) as Record<string, unknown> | null
    return { ...(base ?? {}), models: await dockerModels(ctx, await dockerEndpoint(ctx, containerId(install))) }
  },

  async verify(install, version, ctx, baseline) {
    const first = await compose.verify(install, version, ctx, baseline)
    if (!first.ok) return first
    const notes: string[] = first.output ? [first.output] : []
    // The container is up. The API must say the new version, steadily, and still list every model that was installed.
    const e = await dockerEndpoint(ctx, containerId(install))
    let seen: string | null = null
    for (let i = 0; i < 20; i++) {
      const r = await ctx.run(curlAt(e, '/api/version'), { timeoutMs: 20_000 })
      try { seen = r.code === 0 ? JSON.parse(r.output).version ?? null : null } catch { seen = null }
      if (seen === version) break
      await ctx.sleep(3_000)
    }
    if (seen !== version) return { ok: false, message: `the container runs, but Ollama's API says ${seen ?? 'nothing'}, not ${version}` }
    await ctx.sleep(3_000)
    const again = await ctx.run(curlAt(e, '/api/version'), { timeoutMs: 20_000 })
    if (again.code !== 0 || !again.output.includes(`"${version}"`)) return { ok: false, message: 'Ollama stopped answering a few seconds after it came up' }
    notes.push(`the API answers on ${version} and stayed up`)
    const before = (baseline as { models?: string[] | null } | null)?.models
    const after = await dockerModels(ctx, e)
    if (after === null) return { ok: false, message: 'the API answers but its model list cannot be read' }
    if (before) {
      const lost = before.filter(m => !after.includes(m))
      if (lost.length) return { ok: false, message: `models that were installed no longer list: ${lost.slice(0, 5).join(', ')}` }
      notes.push(`${before.length} installed model${before.length === 1 ? '' : 's'} still listed`)
    }
    return { ok: true, message: `Ollama ${version} verified`, output: notes.join('\n') }
  },
}

/** Ollama, either way it is installed: the script's unit or the Docker image. */
export const ollamaProvider: AppUpdateProvider = {
  id: 'ollama',
  name: 'Ollama',
  async detect(ctx) { return [...(await script.detect(ctx)), ...(await compose.detect(ctx).catch(() => []))] },
  latest: (i, ctx) => (isDocker(i) ? dockerProvider : script).latest(i, ctx),
  preflight: (i, t, ctx) => (isDocker(i) ? dockerProvider : script).preflight(i, t, ctx),
  baseline: (i, ctx) => (isDocker(i) ? dockerProvider : script).baseline!(i, ctx),
  apply: (i, v, ctx) => (isDocker(i) ? dockerProvider : script).apply(i, v, ctx),
  verify: (i, v, ctx, b) => (isDocker(i) ? dockerProvider : script).verify(i, v, ctx, b),
  rollback: (i, snap) => (isDocker(i) ? dockerProvider : script).rollback(i, snap),
  previous: async (i, ctx) => (isDocker(i) ? dockerProvider.previous!(i, ctx) : null),
  restore: async (i, ctx) => (isDocker(i) ? dockerProvider.restore!(i, ctx) : { ok: false, message: 'a script install keeps no copy to go back to; run the installer pinned to the old version' }),
}
