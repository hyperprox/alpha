'use client'

import { useEffect, useState, useCallback } from 'react'
import Link from 'next/link'
import { apiJson, atLeast, failureText } from '@/lib/api'
import { useReconnected, useSession } from '@/lib/session'
import { ErrorNotice } from '@/components/layout/ErrorNotice'
import { HudHeader, Icon, Page, Panel, Pill, styles as ks, type StatChip } from '@/components/visual/kit'
import ss from './settings.module.css'
import { APP_VERSION, GIT_SHA, GIT_DESCRIBE, versionLabel } from '@/components/layout/version'

// ---------------------------------------------------------------------------
//  Types
// ---------------------------------------------------------------------------

interface CredentialField {
  provider: string
  key:      string
  label:    string
  value:    string
  masked:   boolean
  isSet:    boolean
}

interface TestResult {
  success: boolean
  message?: string
  /** Extra lines a test may add (Cloudflare: token status, what the token was seen to do). */
  details?: string[]
  error?:  string
}

// ---------------------------------------------------------------------------
//  Helpers
// ---------------------------------------------------------------------------

const CATEGORY_META: Record<string, { label: string; accent: string; providers: Record<string, string> }> = {
  proxmox: { label: 'Proxmox',        accent: 'var(--warn)', providers: { proxmox: 'Proxmox VE' } },
  // One NPM login lives here (it is the Proxy page's first instance). Further proxies, of any kind, are added on the Proxy page.
  proxy:   { label: 'Proxy',          accent: 'var(--accent)', providers: { npm: 'Nginx Proxy Manager' } },
  dns:     { label: 'DNS',            accent: 'var(--accent-2)', providers: { godaddy: 'GoDaddy', cloudflare: 'Cloudflare' } },
  remote:  { label: 'Remote access',  accent: 'var(--good)', providers: { tailscale: 'Tailscale', netbird: 'NetBird', 'routeros-write': 'MikroTik WireGuard (write, limited group)' } },
  system:  { label: 'System',         accent: 'var(--text-muted)', providers: { hyperprox: 'HyperProx' } },
}

// A connection counts as set up by one rule everywhere on this page (badge, tab dot, headline).
// Remote access providers have optional fields (OAuth instead of a token, defaults): one secret is enough.
function isConfigured(category: string, fields: CredentialField[]): boolean {
  if (fields.length === 0) return false
  return category === 'remote' ? fields.some(f => f.masked && f.isSet) : fields.every(f => f.isSet)
}

// Only Proxmox and the proxy manager are needed for HyperProx to work; the rest are optional extras.
const REQUIRED = new Set(['proxmox', 'npm'])

// The HyperProx app URL has nothing to test, so it gets no Test button.
const UNTESTABLE = new Set(['system'])

// The other settings pages, as tiles on this one.
const AREAS: Array<{ href: string; label: string; icon: string; sub: string }> = [
  { href: '/settings/setup-checklist', label: 'Setup checklist', icon: 'check',  sub: "The installer's questions, for anything you skipped." },
  { href: '/settings/users',           label: 'Users',           icon: 'lock',   sub: 'Who can sign in, with which role. Invite someone with a one-time link.' },
  { href: '/settings/sign-in',        label: 'Single sign-on',  icon: 'lock',   sub: 'Let people sign in with your identity provider or directory, and map groups to roles. Never unlocks the vault.' },
  { href: '/settings/secrets',         label: 'Secrets',         icon: 'lock',   sub: 'What the vault holds. Revealing one may ask for your master password again.' },
  { href: '/settings/api-tokens',      label: 'API tokens',      icon: 'plug',   sub: 'Bearer tokens for scripts and agents.' },
  { href: '/settings/notifications#public-address', label: 'Public address', icon: 'network', sub: 'The address messages link to (the Discord "Open" link). Set it to the address you open HyperProx at from your phone.' },
  { href: '/settings/notifications',   label: 'Notifications',   icon: 'alarm',  sub: 'Where HyperProx tells you something needs attention.' },
  { href: '/settings/balance',         label: 'Load balancing & quiet windows', icon: 'check', sub: 'What a balancing plan evens out, and when guests may be moved: outside backups and your busy hours. Bandwidth for moves.' },
  { href: '/settings/naming',          label: 'Naming & addresses', icon: 'network', sub: 'The network, address range, ID scheme and DHCP policy for new guests.' },
  { href: '/catalogue/settings',       label: 'Container ID rule', icon: 'plugin', sub: 'The older ID pattern, used only until Naming & addresses is saved. This tile goes away once it is.' },
  { href: '/settings/audit',           label: 'Audit log',       icon: 'check',  sub: 'Who did what and when: the last 200 recorded actions. Read-only.' },
  { href: '/updates#hyperprox',        label: 'HyperProx updates', icon: 'check', sub: 'This version, the update channel, and installing a newer HyperProx.' },
]

// ---------------------------------------------------------------------------
//  Credential section for one provider
// ---------------------------------------------------------------------------

function ProviderSection({
  category, provider, providerLabel, accent, fields, onSave, onTest,
}: {
  category:      string
  provider:      string
  providerLabel: string
  accent:        string
  fields:        CredentialField[]
  onSave:        (category: string, provider: string, values: Record<string, string>) => Promise<TestResult>
  onTest:        (category: string, provider: string) => Promise<TestResult>
}) {
  const [values,   setValues]   = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map(f => [f.key, '']))
  )
  const [revealed, setRevealed] = useState<Record<string, boolean>>({})
  const [saving,   setSaving]   = useState(false)
  const [testing,  setTesting]  = useState(false)
  const [result,   setResult]   = useState<TestResult | null>(null)
  const [saved,    setSaved]    = useState(false)

  const providerFields = fields.filter(f => f.provider === provider)

  const typed = Object.values(values).some(v => v.trim() !== '')

  const handleSave = async () => {
    if (!typed) return
    setSaving(true)
    setSaved(false)
    const payload = Object.fromEntries(
      Object.entries(values).filter(([, v]) => v.trim() !== '')
    )
    const r = await onSave(category, provider, payload)
    setSaving(false)
    if (!r.success) { setResult(r); return }
    setResult(null)
    setValues(Object.fromEntries(fields.map(f => [f.key, ''])))
    setSaved(true)
    setTimeout(() => setSaved(false), 2000)
  }

  const handleTest = async () => {
    setTesting(true)
    setResult(null)
    const r = await onTest(category, provider)
    setResult(r)
    setTesting(false)
  }

  const allSet = isConfigured(category, providerFields)

  return (
    <section className={ss.item} aria-label={providerLabel}>
      {/* Provider header: a lit dot and "Configured" once every secret it needs is saved */}
      <div className={ss.itemHead} style={{ flexWrap: 'wrap' }}>
        <i className={ks.hdot} data-tone={allSet ? 'good' : 'unknown'} aria-hidden
           style={allSet ? { background: accent, boxShadow: `0 0 6px ${accent}` } : undefined} />
        <h3 className="font-display" style={{ margin: 0, fontSize: 18, fontWeight: 700, letterSpacing: '0.06em', color: allSet ? 'var(--text-bright)' : 'var(--text-muted)' }}>
          {providerLabel}
        </h3>
        {allSet ? <Pill tone="good">Configured</Pill> : <span className={ks.srOnly}>not configured</span>}
        <div className={ss.acts} style={{ marginLeft: 'auto', marginTop: 0, paddingTop: 0 }}>
          {!UNTESTABLE.has(category) && (
            <button type="button" onClick={handleTest} disabled={testing} className={`${ks.btn} ${ks.btnGhost}`}>
              {testing ? 'Testing...' : 'Test'}
            </button>
          )}
          <button type="button" onClick={handleSave} disabled={saving || !typed}
            title={typed ? undefined : 'Type a new value first'} className={`${ks.btn} ${ks.btnPri}`}>
            {saved ? '✓ Saved' : saving ? 'Saving...' : 'Save'}
          </button>
        </div>
      </div>

      {/* Test result */}
      {result && (
        <p role="status" className="px-3 py-2 text-sm" style={{
          margin: 0, borderRadius: 9,
          background: result.success ? 'color-mix(in srgb, var(--good) 8%, transparent)' : 'color-mix(in srgb, var(--crit) 8%, transparent)',
          color:      result.success ? 'var(--good)' : 'var(--crit-soft)',
          border:     `1px solid ${result.success ? 'color-mix(in srgb, var(--good) 30%, transparent)' : 'color-mix(in srgb, var(--crit) 30%, transparent)'}`,
        }}>
          {result.success ? `✓ ${result.message ?? 'Connection successful'}` : `✗ ${result.error}`}
          {result.success && result.details?.map((d, i) => (
            <span key={i} className="block text-xs mt-1" style={{ color: 'var(--text-dim)' }}>{d}</span>
          ))}
        </p>
      )}

      {/* Fields */}
      <div className={ss.fields}>
        {providerFields.map(field => {
          const id = `cred-${category}-${provider}-${field.key}`
          return (
            <div key={field.key} className={ks.field}>
              <label htmlFor={id} className="font-mono" style={{ fontSize: 11, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--text-muted)' }}>
                {field.label}
                {field.isSet && <span style={{ color: 'var(--good)', marginLeft: 6 }}>✓<span className={ks.srOnly}> saved</span></span>}
              </label>
              <div className="relative">
                <input
                  id={id}
                  type={field.masked && !revealed[field.key] ? 'password' : 'text'}
                  className={ks.input}
                  style={field.masked ? { paddingRight: 64 } : undefined}
                  value={values[field.key]}
                  placeholder={field.isSet ? (field.masked ? '••••••••' : field.value) : `Enter ${field.label.toLowerCase()}...`}
                  onChange={e => setValues(v => ({ ...v, [field.key]: e.target.value }))}
                />
                {field.masked && (
                  <button
                    type="button"
                    onClick={() => setRevealed(r => ({ ...r, [field.key]: !r[field.key] }))}
                    className={ss.reveal}
                    aria-label={`${revealed[field.key] ? 'Hide' : 'Show'} ${field.label}`}
                  >
                    {revealed[field.key] ? 'hide' : 'show'}
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}

// ---------------------------------------------------------------------------
//  How long the vault stays unlocked with nobody signed in (About panel)
// ---------------------------------------------------------------------------

interface IdleLock { minutes: number; source: 'saved' | 'env' | 'default'; min: number; max: number }

function IdleLockRow({ isOwner }: { isOwner: boolean }) {
  const [v, setV] = useState<IdleLock | null>(null)
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [readAt, setReadAt] = useState<Date | null>(null)

  const load = useCallback(async () => {
    const r = await apiJson<{ data: IdleLock }>('/api/settings/vault/idle-lock')
    if (r.ok && r.body?.data) { setV(r.body.data); setReadAt(new Date()) }
  }, [])
  useEffect(() => { void load() }, [load])
  useReconnected(() => { void load() })

  async function save() {
    setBusy(true); setError('')
    const r = await apiJson<{ data: IdleLock }>('/api/settings/vault/idle-lock', 'PUT', { minutes: Number(value) })
    setBusy(false)
    if (!r.ok || !r.body?.data) { setError(r.error ?? 'Could not save it'); return }
    setV(r.body.data); setReadAt(new Date()); setEditing(false)
  }

  return (
    <>
      <dt style={{ color: 'var(--text-muted)' }}>Locks after</dt>
      <dd>
        {v === null ? <span style={{ color: 'var(--text-muted)' }}>reading…</span> : (
          <>
            <span className="font-mono" title={readAt ? `read ${readAt.toLocaleTimeString()}` : undefined}>{v.minutes} min idle</span>
            <span style={{ color: 'var(--text-muted)' }}> · {v.source === 'saved' ? 'set here' : v.source === 'env' ? 'set when HyperProx was installed' : 'the default'}</span>
            {isOwner && !editing && <> · <button type="button" className={ss.mini} onClick={() => { setValue(String(v.minutes)); setEditing(true) }}>Change</button></>}
            {!isOwner && <span style={{ color: 'var(--text-muted)' }}> · only the owner changes it</span>}
            {editing && (
              <form onSubmit={e => { e.preventDefault(); void save() }} className="flex flex-wrap items-center gap-2" style={{ marginTop: 6 }}>
                <input type="number" min={v.min} max={v.max} value={value} onChange={e => setValue(e.target.value)} aria-label="Minutes idle before the vault locks" className={ks.input} style={{ width: 96 }} />
                <span style={{ color: 'var(--text-muted)' }}>minutes ({v.min} to {v.max})</span>
                <button type="submit" className={`${ks.btn} ${ks.btnPri}`} disabled={busy || !value}>{busy ? 'Saving...' : 'Save'}</button>
                <button type="button" className={`${ks.btn} ${ks.btnGhost}`} onClick={() => { setEditing(false); setError('') }}>Cancel</button>
              </form>
            )}
            {error && <span role="alert" style={{ display: 'block', color: 'var(--crit-soft)', marginTop: 4 }}>{error}</span>}
          </>
        )}
      </dd>
    </>
  )
}

// ---------------------------------------------------------------------------
//  Main settings page
// ---------------------------------------------------------------------------

export default function SettingsPage() {
  const [tab,    setTab]    = useState<'proxmox' | 'proxy' | 'dns' | 'remote' | 'system'>('proxmox')
  const [fields, setFields] = useState<Record<string, CredentialField[]>>({})
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const { role, status } = useSession()
  // Whether Naming & addresses is saved: if so the older Container ID rule is dead and its tile is hidden.
  const [namingSaved, setNamingSaved] = useState<boolean | null>(null)
  useEffect(() => {
    void apiJson<{ data: { settings: unknown | null } }>('/api/catalogue/wizard/naming').then(r => { if (r.ok) setNamingSaved(!!r.body?.data?.settings) })
  }, [])

  const fetchCategory = useCallback(async (category: string) => {
    const res  = await fetch(`/api/settings/${category}`)
    const json = await res.json()
    if (!json.success) throw new Error(json.error ?? `Could not read the ${category} settings`)
    setFields(f => ({ ...f, [category]: json.data }))
  }, [])

  const loadAll = useCallback(() => {
    setLoading(true)
    setLoadError(null)
    Promise.all(['proxmox', 'proxy', 'dns', 'remote', 'system'].map(fetchCategory))
      .catch(e => setLoadError(failureText(e)))
      .finally(() => setLoading(false))
  }, [fetchCategory])

  const chooseTab = (cat: string) => {
    setTab(cat as any)
    try {
      const url = new URL(window.location.href)
      url.searchParams.set('tab', cat)
      window.history.replaceState(window.history.state, '', url.toString())
    } catch { /* the tab still switches without the link */ }
  }

  useEffect(() => {
    loadAll()
    // Other pages link straight to a tab (?tab=remote).
    const want = new URLSearchParams(window.location.search).get('tab')
    if (want && want in CATEGORY_META) setTab(want as any)
  }, [loadAll])

  useReconnected(loadAll)

  // Saving or testing a connection sends a stored secret somewhere, so the API asks for a confirmation first; the
  // shared dialog shows it and sends the request again (lib/confirm-bus.ts).
  const sendJson = async (call: () => Promise<Response>): Promise<{ res: Response; json: any }> => {
    const res = await call()
    return { res, json: await res.json().catch(() => ({})) }
  }

  const handleSave = async (category: string, provider: string, values: Record<string, string>): Promise<TestResult> => {
    try {
      const { json } = await sendJson(() => fetch(`/api/settings/${category}/${provider}`, {
        method:  'PUT',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify(values),
      }))
      if (json?.success) fetchCategory(category)
      return { success: !!json?.success, error: json?.error ?? 'Could not save' }
    } catch (e: any) {
      return { success: false, error: failureText(e) }
    }
  }

  const handleTest = async (category: string, provider: string): Promise<TestResult> => {
    try {
      const { json } = await sendJson(() => fetch(`/api/settings/test/${category}/${provider}`, { method: 'POST' }))
      return { success: json.success, message: json.data?.message,
        details: Array.isArray(json.data?.details) ? json.data.details.map(String) : undefined,
        error: json.error ?? json.data?.error ?? 'Test failed' }
    } catch (e: any) {
      return { success: false, error: failureText(e) }
    }
  }

  const meta = CATEGORY_META[tab]

  if (role && !atLeast(role, 'admin')) {
    return (
      <Page>
        <Panel title="Settings">
          <p className={ks.callout} style={{ margin: 0 }}>
            Your role can&apos;t view settings. Ask an owner or admin if you need a change.
          </p>
        </Panel>
      </Page>
    )
  }

  // The HUD's reading, from the credentials already loaded. Only Proxmox and the proxy manager are needed;
  // the other connections are optional, so they are counted separately and never make setup look unfinished.
  const providers = (Object.keys(CATEGORY_META) as Array<keyof typeof CATEGORY_META>).flatMap(cat =>
    Object.keys(CATEGORY_META[cat].providers).map(provider => {
      const pf = (fields[cat] ?? []).filter(f => f.provider === provider)
      return { cat, provider, shown: pf.length > 0, set: isConfigured(cat, pf), required: REQUIRED.has(provider) }
    })).filter(p => p.shown)
  const required = providers.filter(p => p.required)
  const requiredSet = required.filter(p => p.set).length
  const optionalSet = providers.filter(p => !p.required && p.set).length
  const vaultWord = status ? (status.locked ? 'Vault locked' : 'Vault unlocked') : 'Vault'
  const chips: StatChip[] = [
    { label: 'required set', value: loading ? '…' : `${requiredSet}/${required.length}`, tone: !loading && required.length > 0 && requiredSet === required.length ? 'good' : 'accent' },
    { label: 'optional set up', value: loading ? '…' : String(optionalSet) },
    { label: 'your role', value: role ?? '…', tone: 'violet' },
  ]
  const headline = loading ? 'Reading your settings…'
    : loadError ? 'Settings'
    : requiredSet === required.length
      ? `Required connections saved, ${optionalSet} optional connection${optionalSet === 1 ? '' : 's'} set up`
      : `${requiredSet} of ${required.length} required connections saved`

  return (
    <Page>
      <HudHeader level={2} label="Settings overview" icon="lock"
        eyebrow={[vaultWord, 'Credentials'].join(' · ')}
        title={headline}
        chips={chips}
      />

      {loadError && (
        <ErrorNotice message={loadError}>
          <button type="button" className={`${ks.btn} ${ks.btnGhost}`} onClick={loadAll}>Try again</button>
        </ErrorNotice>
      )}

      <Panel title="Connections" sub="the logins HyperProx uses">
        {/* Category tabs */}
        <div className={ss.tabs} role="group" aria-label="Credential category">
          {(Object.keys(CATEGORY_META) as Array<keyof typeof CATEGORY_META>).map(cat => {
            const m = CATEGORY_META[cat]
            const catFields = fields[cat] ?? []
            const allSet = catFields.length > 0 && Object.keys(m.providers).some(p => isConfigured(cat, catFields.filter(f => f.provider === p)))
            return (
              <button key={cat} type="button" onClick={() => chooseTab(cat)} aria-pressed={tab === cat} className={ss.tab}
                style={tab === cat ? { color: m.accent, borderColor: `color-mix(in srgb, ${m.accent} 45%, transparent)` } : undefined}>
                {m.label}
                {allSet && <><i className={ks.hdot} aria-hidden style={{ background: m.accent, boxShadow: 'none' }} /><span className={ks.srOnly}>, all set</span></>}
              </button>
            )
          })}
        </div>

        {loading ? (
          <p className={`${ks.empty} animate-pulse`} style={{ marginTop: 14 }}>Loading credentials...</p>
        ) : (
          <div className="flex flex-col gap-3" style={{ marginTop: 14 }}>
            {tab === 'proxy' && (
              <p className={ks.callout} style={{ margin: 0 }}>
                More proxies (a second NPM, Traefik, Caddy, HAProxy, Pangolin) are added on the <Link href="/proxy" style={{ color: 'var(--accent)' }}>Proxy page</Link>.
              </p>
            )}
            {Object.entries(meta.providers).map(([provider, label]) => {
              const providerFields = (fields[tab] ?? []).filter(f => f.provider === provider)
              if (providerFields.length === 0) return null
              return (
                <ProviderSection
                  key={provider}
                  category={tab}
                  provider={provider}
                  providerLabel={label}
                  accent={meta.accent}
                  fields={providerFields}
                  onSave={handleSave}
                  onTest={handleTest}
                />
              )
            })}
          </div>
        )}
      </Panel>
      {/* Section tiles: every other settings page, one tap away */}
      <Panel title="Settings areas" sub="everything else lives here">
        <ul className={ss.areas}>
          {AREAS.filter(a => !(a.href === '/catalogue/settings' && namingSaved)).map(a => (
            <li key={a.href}>
              <Link href={a.href} className={ss.area}>
                <span><Icon name={a.icon} />{a.label}<i aria-hidden>&rarr;</i></span>
                <small>{a.sub}</small>
              </Link>
            </li>
          ))}
        </ul>
      </Panel>

      <Panel title="About" sub="the HyperProx you are running" href="/updates#hyperprox" linkLabel="Updates">
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
          <dt style={{ color: 'var(--text-muted)' }}>Version</dt><dd className="font-mono">{APP_VERSION === 'unknown' ? 'dev' : `v${APP_VERSION}`}</dd>
          <dt style={{ color: 'var(--text-muted)' }}>Commit</dt><dd className="font-mono">{GIT_SHA || 'unknown'}</dd>
          <dt style={{ color: 'var(--text-muted)' }}>Build</dt><dd className="font-mono" title={GIT_DESCRIBE ? `git describe: ${GIT_DESCRIBE}` : undefined}>{versionLabel()}</dd>
          <IdleLockRow isOwner={role === 'owner'} />
        </dl>
      </Panel>

    </Page>
  )
}
