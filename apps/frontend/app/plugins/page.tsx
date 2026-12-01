'use client'

// =============================================================================
//  HyperProx — Plug-ins
//
//  A gallery, not a settings table. Each card carries the plug-in's own live
//  output, so you can see what it renders before you place it anywhere — and
//  so a plug-in that is quietly returning nothing is obvious at a glance rather
//  than after you have wired it into a pane.
// =============================================================================

import { failureText } from '@/lib/api'
import { useCallback, useEffect, useRef, useState } from 'react'
import { AUTO_CONNECT_PLUGINS, autoConnectWord, isNotConfigured, type AutoConnectSummary } from '@/lib/plugin-status'
import Link from 'next/link'
import { Page, HudHeader, Panel, styles } from '@/components/visual/kit'
import { PlexSignIn } from '@/components/plugins/plex/SignIn'
import { AutoConnectPanel } from '@/components/plugins/AutoConnect'
import { RemovedGuestsNotice } from '@/components/removed-guests/RemovedGuestsNotice'
import { DisconnectPlugin } from '@/components/plugins/DisconnectPlugin'
import { LOCAL_PLUGINS } from '@local-plugins'

interface PluginSetting {
  key: string; label: string; type: 'text' | 'secret' | 'url' | 'toggle'
  required: boolean; hint?: string; value: string; isSet: boolean
  /** A heading shown above this setting and the ones after it. */
  section?: string
}

interface PluginCard {
  id: string; name: string; description: string
  kind: 'tile' | 'device'; icon: string
  settings: PluginSetting[]; configured: boolean; missing: string[]
  /** What it still needs, in words (the API's pluginNeeds; never empty when not set up). */
  needs?: string
  hasDetail: boolean
}

interface Finding {
  /** null for a plug-in with its own device list (PBS): it is added on `page`, not by an address setting. */
  pluginId: string; setting: string | null; page?: string | null; label: string
  address: string; source: string; needs: string[]
}

interface TileData {
  ok: boolean; error?: string; headline?: string
  /** not_configured: nothing to talk to yet (shown as not set up). */
  code?: string
  tone?: 'good' | 'warn' | 'bad'
  rows?: Array<{ label: string; value: string; tone?: 'good' | 'warn' | 'bad' }>
}

const ACCENT = 'var(--accent)'
const BORDER = 'var(--border)'

// Semantic colour, kept separate from the accent so "healthy" never reads as
// "selected" and vice versa.
const TONE: Record<string, string> = {
  good: 'var(--good)', warn: 'var(--warn)', bad: 'var(--crit)', idle: 'var(--text-dim)',
}

/** "read just now", "read 4 min ago", "read 2 h ago". */
function readAgo(at: number): string {
  const m = Math.floor((Date.now() - at) / 60_000)
  if (m < 1) return 'read just now'
  if (m < 60) return `read ${m} min ago`
  return `read ${Math.floor(m / 60)} h ago`
}

function Label({ children }: { children: React.ReactNode }) {
  return (
    <span className="mb-1.5 block font-mono text-[11px] uppercase tracking-[0.14em]" style={{ color: 'var(--text-muted)' }}>
      {children}
    </span>
  )
}

// ---------------------------------------------------------------------------
//  Live output, rendered exactly as a pane tile would render it
// ---------------------------------------------------------------------------

function Preview({ data, loading, configured = true }: { data?: TileData; loading: boolean; configured?: boolean }) {
  if (loading) {
    return (
      <div className="flex h-[132px] items-center justify-center rounded border font-mono text-[11px]"
        style={{ borderColor: BORDER, background: 'var(--ground-deep)', color: 'var(--text-dimmer)' }}>
        reading…
      </div>
    )
  }

  if (!data) {
    return (
      <div className="flex h-[132px] items-center justify-center rounded border border-dashed font-mono text-[11px]"
        style={{ borderColor: 'var(--border-strong)', background: 'var(--ground)', color: 'var(--text-dimmer)' }}>
        {configured ? 'no reading yet' : 'not set up'}
      </div>
    )
  }

  if (!data.ok) {
    const unset = isNotConfigured(data.error, data.code)
    return (
      <div className="flex h-[132px] flex-col justify-center gap-1.5 rounded border px-3.5"
        style={{ borderColor: unset ? 'var(--border-strong)' : 'color-mix(in srgb, var(--crit) 33%, transparent)', background: 'var(--ground-deep)' }}>
        <span className="font-mono text-[11px] uppercase tracking-[0.14em]" style={{ color: unset ? 'var(--text-muted)' : TONE.bad }}>
          {unset ? 'not set up' : 'not reporting'}
        </span>
        <span className="text-sm leading-relaxed" style={{ color: 'var(--text-soft)' }}>
          {data.error}
        </span>
      </div>
    )
  }

  const tone = TONE[data.tone ?? 'good']
  return (
    <div className="flex h-[132px] flex-col rounded border px-3.5 py-3"
      style={{ borderColor: BORDER, background: 'var(--ground)' }}>
      <div className="flex items-baseline gap-2">
        <span className="h-1.5 w-1.5 flex-shrink-0 rounded-full"
          style={{ background: tone, boxShadow: `0 0 6px ${tone}` }} />
        <span className="truncate text-[15px] font-semibold" style={{ color: 'var(--text-bright)' }}>
          {data.headline}
        </span>
      </div>

      <div className="mt-2 flex flex-col gap-1 overflow-hidden">
        {(data.rows ?? []).slice(0, 4).map((r, i) => (
          <div key={i} className="flex items-baseline gap-2 font-mono text-xs">
            <span className="w-[92px] flex-shrink-0 truncate" style={{ color: 'var(--text-dim)' }}>{r.label}</span>
            <span className="truncate tabular-nums" style={{ color: r.tone ? TONE[r.tone] : 'var(--text-soft)' }}>
              {r.value}
            </span>
          </div>
        ))}
        {!data.rows?.length && (
          <span className="text-sm" style={{ color: 'var(--text-dimmer)' }}>nothing to report</span>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
//  Settings — the form is generated from what the plug-in declares
// ---------------------------------------------------------------------------

/**
 * "Test Lidarr": reads /api/v1/system/status with what is SAVED (never with what is typed in the form, so a typed key can
 * never be sent to a typed address), and says whether Lidarr answered. Shown only once an address and key are saved.
 */
function LidarrTest({ plugin }: { plugin: PluginCard }) {
  const saved = (plugin.settings.find(x => x.key === 'lidarr_url')?.value ?? '') !== '' && !!plugin.settings.find(x => x.key === 'lidarr_key')?.isSet
  const [state, setState] = useState<{ busy: boolean; ok?: boolean; text?: string }>({ busy: false })
  if (!saved) return null
  const run = async () => {
    setState({ busy: true })
    try {
      const r = await fetch('/api/plugins/arrstack/lidarr/test').then(x => x.json())
      const d = r?.data
      setState(d?.ok ? { busy: false, ok: true, text: `Lidarr ${d.version} answered.` } : { busy: false, ok: false, text: d?.error ?? r?.error ?? 'The test could not run.' })
    } catch { setState({ busy: false, ok: false, text: 'The test could not run.' }) }
  }
  return (
    <div className="flex flex-wrap items-center gap-3 border-t px-6 py-3" style={{ borderColor: BORDER }}>
      <button type="button" onClick={run} disabled={state.busy} className={styles.btn}>{state.busy ? 'Testing…' : 'Test Lidarr'}</button>
      {state.text && <span role="status" className="text-[13px]" style={{ color: state.ok ? 'var(--good)' : 'var(--warn)', overflowWrap: 'anywhere' }}>{state.text}</span>}
    </div>
  )
}

function SettingsDialog({ plugin, onSave, onClose, known, onSignedIn, onDisconnect }: {
  plugin: PluginCard
  onSave: (values: Record<string, string>) => Promise<string | null | void> | void
  onClose: () => void
  /** Disconnect: forget every setting (null when it worked, else the error). */
  onDisconnect?: () => Promise<string | null>
  /** Plex: an address Scan for services found, to preselect in Sign in with Plex. */
  known?: string | null
  /** Plex: Sign in with Plex saved the server. */
  onSignedIn?: (r: { server: string; url: string; note?: string }) => void
}) {
  const [values, setValues] = useState<Record<string, string>>(
    Object.fromEntries(plugin.settings.map(s => [s.key, s.type === 'secret' ? '' : s.value])),
  )
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-6" style={{ background: 'var(--scrim)', backdropFilter: 'blur(4px)' }}>
      <form
        onSubmit={async e => {
          e.preventDefault()
          setSaving(true); setErr(null)
          const problem = await onSave(values)
          setSaving(false)
          if (problem) setErr(problem)
        }}
        className="w-full max-w-md rounded-xl border overflow-y-auto"
        style={{ background: 'linear-gradient(135deg, var(--surface), var(--surface-hi))', borderColor: 'var(--border-strong)', boxShadow: 'var(--shadow)', maxHeight: 'calc(100dvh - 48px)' }}
      >
        <div className="flex items-center gap-3 border-b px-6 py-4" style={{ borderColor: BORDER }}>
          <span className="flex h-8 w-8 items-center justify-center rounded border text-base"
            style={{ borderColor: 'var(--border-strong)', background: 'var(--ground)' }}>{plugin.icon}</span>
          <div>
            <h2 className="font-display text-[20px] font-semibold" style={{ color: 'var(--text-bright)' }}>{plugin.name}</h2>
            <p className="text-[13px]" style={{ color: 'var(--text-muted)' }}>
              Stored encrypted. Secrets are never sent back here.
            </p>
          </div>
        </div>

        <div className="flex flex-col gap-4 px-6 py-5">
          {plugin.id === 'plex' && onSignedIn && (
            <div>
              <h3 className="mb-3 mt-2 font-display text-[15px] font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--accent)' }}>Sign in with Plex</h3>
              <PlexSignIn known={known} onDone={onSignedIn} />
              <p className="mt-3 text-[12.5px] leading-relaxed" style={{ color: 'var(--text-dimmer)' }}>
                Or enter the server address and token by hand below.
              </p>
            </div>
          )}
          {plugin.settings.map(s => (
            <div key={s.key}>
              {s.section && (
                <h3 className="mb-3 mt-2 font-display text-[15px] font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--accent)' }}>{s.section}</h3>
              )}
              {s.type === 'toggle' ? (
                <label className="flex items-center gap-3" style={{ minHeight: 40, cursor: 'pointer' }}>
                  <input type="checkbox" checked={values[s.key] === 'yes'} style={{ width: 22, height: 22, accentColor: 'var(--accent)' }}
                    onChange={e => setValues(v => ({ ...v, [s.key]: e.target.checked ? 'yes' : 'no' }))} />
                  <span className="text-sm" style={{ color: 'var(--text-bright)' }}>{s.label}</span>
                </label>
              ) : (<>
              <Label>{s.label}{!s.required && <span style={{ color: 'var(--text-dimmer)' }}> · optional</span>}</Label>
              <input
                type={s.type === 'secret' ? 'password' : 'text'}
                value={values[s.key] ?? ''}
                onChange={e => setValues(v => ({ ...v, [s.key]: e.target.value }))}
                required={s.required && !(s.type === 'secret' && s.isSet)}
                placeholder={s.type === 'secret' && s.isSet ? '•••••••• — leave blank to keep' : ''}
                autoComplete="off"
                className={styles.input}
              />
              </>)}
              {s.hint && (
                <p className="mt-1.5 text-[12.5px] leading-relaxed" style={{ color: 'var(--text-dimmer)' }}>{s.hint}</p>
              )}
            </div>
          ))}
        </div>

        {err && (
          <div role="alert" className="border-t px-6 py-3 text-[13px]" style={{ borderColor: BORDER, color: 'var(--crit)', overflowWrap: 'anywhere' }}>{err}</div>
        )}
        {plugin.id === 'arrstack' && <LidarrTest plugin={plugin} />}
        {onDisconnect && <DisconnectPlugin plugin={plugin} onDisconnect={onDisconnect} />}
        <div className="flex justify-end gap-2 border-t px-6 py-4" style={{ borderColor: BORDER }}>
          <button type="button" onClick={onClose}
            className={styles.btn}>Cancel</button>
          <button type="submit"
            disabled={saving} className={`${styles.btn} ${styles.btnPri}`}>{saving ? 'Saving…' : 'Save and test'}</button>
        </div>
      </form>
    </div>
  )
}

// ---------------------------------------------------------------------------

interface PluginIdea {
  slug: string; name: string; would: string; category: string; api?: string
}

/**
 * A pre-filled issue on GitHub, opened in the user's own browser.
 *
 * Deliberately not posted by the server: HyperProx holds no GitHub token, so a
 * request arrives under the name of the person who wants it, and no installation
 * has to store a credential for a button to work.
 */
function requestUrl(repo: string, idea?: PluginIdea): string {
  const title = idea ? `Plug-in request: ${idea.name}` : 'Plug-in request: '
  const body = [
    `**What it should talk to:** ${idea?.name ?? ''}`,
    idea?.api ? `**API:** ${idea.api}` : '**API:** ',
    '',
    '**What I would want it to show**',
    idea?.would ?? '',
    '',
    '**How I run it** — version, how it is deployed, anything unusual:',
    '',
    '',
    '---',
    'Sent from the HyperProx plug-in catalogue.',
  ].join('\n')
  return `https://github.com/${repo}/issues/new` +
         `?labels=${encodeURIComponent('plug-in request')}` +
         `&title=${encodeURIComponent(title)}` +
         `&body=${encodeURIComponent(body)}`
}

export default function PluginsPage() {
  const [ideas, setIdeas] = useState<PluginIdea[]>([])
  const [repo,  setRepo]  = useState('hyperprox/hyperprox')

  useEffect(() => {
    fetch('/api/plugins/wishlist')
      .then(r => r.json())
      .then(d => { if (d.success) { setIdeas(d.data.ideas); setRepo(d.data.repo) } })
      .catch(() => { /* the catalogue simply shows nothing extra */ })
  }, [])

  const [plugins, setPlugins] = useState<PluginCard[]>([])
  const [data,    setData]    = useState<Record<string, TileData>>({})
  const [readAt,  setReadAt]  = useState<Record<string, number>>({})
  const [tick,    setTick]    = useState(0)
  const [busy,    setBusy]    = useState<Record<string, boolean>>({})
  const [editing, setEditing] = useState<PluginCard | null>(null)
  const [notice,  setNotice]  = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [scanning, setScanning] = useState(false)
  const [findings, setFindings] = useState<Finding[] | null>(null)
  // What auto-connect is doing: a plug-in it handles does not show "needs …" and Set up while it connects or waits for a pick.
  const [auto, setAuto] = useState<AutoConnectSummary | null>(null)
  const loadAuto = useCallback(async () => {
    const r = await fetch('/api/auto-connect').then(x => x.json()).catch(() => null)
    setAuto(r?.success ? r.data : null)
  }, [])
  useEffect(() => { void loadAuto() }, [loadAuto])

  const readOne = useCallback(async (id: string, quiet = false): Promise<TileData> => {
    if (!quiet) setBusy(b => ({ ...b, [id]: true }))
    let out: TileData
    try {
      const res = await fetch(`/api/plugins/${id}/data`).then(r => r.json())
      out = res.success ? res.data : { ok: false, error: res.error }
      // Still being read on the server: ask again shortly (a few times) instead of showing it as a failure.
      for (let i = 0; i < 20 && out && (out as any).loading; i++) {
        await new Promise(r => setTimeout(r, 2500))
        const again = await fetch(`/api/plugins/${id}/data`).then(r => r.json())
        out = again.success ? again.data : { ok: false, error: again.error }
      }
    } catch (e: any) {
      out = { ok: false, error: failureText(e) }
    }
    setData(d => ({ ...d, [id]: out }))
    setReadAt(t => ({ ...t, [id]: Date.now() }))
    if (!quiet) setBusy(b => ({ ...b, [id]: false }))
    return out
  }, [])

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/plugins').then(r => r.json())
      if (!res.success) throw new Error(res.error)
      setPlugins(res.data)
      res.data.filter((p: PluginCard) => p.configured).forEach((p: PluginCard) => readOne(p.id))
    } catch (e: any) {
      setNotice(failureText(e))
    } finally {
      setLoading(false)
    }
  }, [readOne])

  useEffect(() => { load() }, [load])

  // `/plugins?settings=<id>` (from a "add its address in settings" message) opens that plug-in's dialog once the list is in.
  const deepLinked = useRef(false)
  useEffect(() => {
    if (deepLinked.current || !plugins.length) return
    deepLinked.current = true
    const id = new URLSearchParams(window.location.search).get('settings')
    const p = id ? plugins.find(x => x.id === id) : null
    if (p) setEditing(p)
  }, [plugins])

  // Re-read quietly once a minute while the tab is showing, and keep the "read … ago" words moving.
  const pluginsRef = useRef<PluginCard[]>([])
  pluginsRef.current = plugins
  useEffect(() => {
    const t = setInterval(() => {
      if (document.hidden) return
      setTick(n => n + 1)
      for (const p of pluginsRef.current) if (p.configured) void readOne(p.id, true)
    }, 60_000)
    return () => clearInterval(t)
  }, [readOne])

  const scan = async () => {
    setScanning(true)
    setFindings(null)
    try {
      const res = await fetch('/api/plugins/discover').then(r => r.json())
      if (!res.success) return setNotice(res.error)
      // What can be connected without a person (an address with no key, or a key the vault holds for that same
      // address) is connected now; the list below keeps only what still needs something.
      const auto = await fetch('/api/auto-connect/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then(r => r.json()).catch(() => null)
      const left = await fetch('/api/plugins').then(r => r.json()).catch(() => null)
      const filled = new Set<string>()
      for (const p of left?.data ?? []) for (const st of p.settings ?? []) if (st.isSet && st.value) filled.add(`${p.id}:${st.key}:${st.value}`)
      const rest = (res.data as Finding[]).filter(f => !(f.setting && filled.has(`${f.pluginId}:${f.setting}:${f.address}`)))
      setFindings(rest)
      await load()
      await loadAuto()
      if (auto?.data?.waited === 'locked') setNotice('HyperProx is locked: what it found is connected once it is unlocked.')
      else if (!res.data.length) setNotice('Nothing found. Only running containers with a readable address are scanned.')
      else if (!rest.length) setNotice('Everything found is connected.')
    } catch (e: any) {
      setNotice(failureText(e))
    } finally {
      setScanning(false)
    }
  }

  // Applying a finding fills in the address only. A key we cannot discover is
  // still a key the user has to paste, and pretending otherwise would just move
  // the failure to the first refresh.
  const applyFinding = async (f: Finding) => {
    if (!f.setting) return   // added on its own page (PBS), not by a setting
    const res = await fetch(`/api/plugins/${f.pluginId}/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ [f.setting]: f.address }),
    }).then(r => r.json())
    if (!res.success) return setNotice(res.error)
    setFindings(prev => (prev ?? []).filter(x => x !== f))
    await load()
    if (f.needs.length) {
      const plugin = plugins.find(p => p.id === f.pluginId)
      setNotice(`${f.label} address saved — it still needs ${f.needs.join(' and ')}.`)
      if (plugin) setEditing(plugin)
    } else {
      readOne(f.pluginId)
    }
  }

  // The one button that gets a plug-in set up (or into its settings): shared by the full cards and the compact rows.
  const setupAction = (p: PluginCard, autoWord: ReturnType<typeof autoConnectWord>) => {
    if (autoWord?.pick) return <a href="#auto-connect" className={`${styles.btn} ${styles.btnPri}`} style={{ textDecoration: 'none' }}>Pick one</a>
    if (autoWord) return null
    if (p.settings.length === 0) {
      if (p.configured && p.hasDetail) return null
      return (
        <Link href={`/plugins/${p.id}`} className={`${styles.btn} ${styles.btnPri}`} style={{ textDecoration: 'none' }}>
          {p.configured ? 'Open' : 'Add one'}
        </Link>
      )
    }
    return <button onClick={() => setEditing(p)} className={`${styles.btn} ${styles.btnPri}`}>{p.configured ? 'Settings' : 'Set up'}</button>
  }

  const configuredCount = plugins.filter(p => p.configured).length

  // Returns the problem to show inside the dialog (it stays open with what was typed), or null once saved.
  const save = async (values: Record<string, string>, plugin?: PluginCard): Promise<string | null> => {
    const p = plugin ?? editing!
    const res = await fetch(`/api/plugins/${p.id}/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(values),
    }).then(r => r.json()).catch(e => ({ success: false, error: failureText(e) }))
    // Settings hold where a stored credential is sent, so saving is confirmed first (the shared dialog).
    if (!res.success) return res.error ?? 'It could not be saved.'
    await load()
    const out = await readOne(p.id)
    if (!out.ok && !isNotConfigured(out.error, out.code)) return `Saved, but the test failed: ${out.error ?? 'no answer'}`
    setEditing(null)
    return null
  }

  // Disconnect (the plug-in's settings): confirmed first, then the list read afresh.
  const disconnect = async (p: PluginCard): Promise<string | null> => {
    const res = await fetch(`/api/plugins/${p.id}/settings`, { method: 'DELETE' }).then(r => r.json()).catch(() => null)
    if (!res?.success) return res?.error ?? `${p.name} was not disconnected.`
    setEditing(null)
    setNotice(`${p.name} is disconnected: its settings and keys are gone, and HyperProx will not add it back by itself.`)
    await load()
    return null
  }

  return (
    <Page>
      <HudHeader level={2} icon="plugin" eyebrow={loading ? 'loading…' : `${configuredCount} of ${plugins.length} configured`} label="Plug-ins overview"
        title="Plug-ins read your devices"
        chips={[
          { label: 'Plug-ins', value: plugins.length },
          { label: 'Configured', value: configuredCount, tone: configuredCount ? 'good' : 'dim' },
          { label: 'Not connected', value: plugins.length - configuredCount, tone: 'dim' },
        ]}
        actions={
          <button onClick={scan} disabled={scanning} className={styles.btn}>
            {scanning ? 'Scanning…' : 'Scan for services'}
          </button>
        }>
        <p style={{ margin: 0, maxWidth: 680, fontSize: 15, lineHeight: 1.6, color: 'var(--text-soft)' }}>
          Plug-ins never see a credential. They declare what they need, and HyperProx makes the
          call on their behalf — so a plug-in can read its own device and nothing else.
        </p>
      </HudHeader>

      {notice && (
        <div className={styles.callout} role="status" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ flex: 1 }}>{notice}</span>
          <button onClick={() => setNotice(null)} className={`${styles.btn} ${styles.btnGhost}`}>dismiss</button>
        </div>
      )}

        <RemovedGuestsNotice/>
        <div id="auto-connect"><AutoConnectPanel plugins={AUTO_CONNECT_PLUGINS} onChanged={() => { void load(); void loadAuto() }} /></div>

        {findings && findings.length > 0 && (
          <Panel title="Found on your cluster" sub={`${findings.length}`}
            actions={<button onClick={() => setFindings(null)} className={`${styles.btn} ${styles.btnGhost}`}>dismiss</button>}>
            <div className="flex flex-col">
              {findings.map((f, i) => (
                <div key={i} className="flex items-center gap-3 border-b py-3 last:border-b-0" style={{ borderColor: 'var(--border-dim)' }}>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-2">
                      <span className="text-[15px] font-semibold" style={{ color: 'var(--text-bright)' }}>{f.label}</span>
                      <span className="font-mono text-xs" style={{ color: 'var(--text-dim)' }}>{f.address}</span>
                    </div>
                    <div className="text-[13px]" style={{ color: 'var(--text-dimmer)' }}>
                      on {f.source}
                      {f.needs.length > 0 && (
                        <span style={{ color: 'var(--warn)' }}> · still needs {f.needs.join(' and ')}</span>
                      )}
                    </div>
                  </div>
                  {f.setting ? (
                    <button onClick={() => applyFinding(f)} className={`${styles.btn} ${styles.btnPri}`}>
                      Use this
                    </button>
                  ) : (
                    <Link href={`${f.page ?? `/plugins/${f.pluginId}`}${f.address && /^https?:\/\//.test(f.address) ? `?url=${encodeURIComponent(f.address)}` : ''}`} className={`${styles.btn} ${styles.btnPri}`}>
                      Add it
                    </Link>
                  )}
                </div>
              ))}
            </div>
          </Panel>
        )}

        {LOCAL_PLUGINS.length > 0 && (
          <Panel title="Local plug-ins" sub="on this install only">
            <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 280px), 1fr))' }}>
              {LOCAL_PLUGINS.map(p => (
                <Link key={p.id} href={`/plugins/local/${p.id}`} className={styles.card} style={{ padding: '14px 16px', display: 'flex', gap: 12, alignItems: 'flex-start', textDecoration: 'none' }}>
                  <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-md border text-lg"
                    style={{ borderColor: 'var(--border-strong)', background: 'var(--ground-deep)' }}>{p.icon ?? '◆'}</span>
                  <span className="min-w-0">
                    <span className="block truncate font-display text-[19px] font-semibold" style={{ color: 'var(--text-bright)' }}>{p.name}</span>
                    <span className="block text-sm leading-snug" style={{ color: 'var(--text-muted)' }}>{p.description}</span>
                  </span>
                </Link>
              ))}
            </div>
          </Panel>
        )}

        <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 340px), 1fr))' }}>
          {plugins.filter(p => p.configured).map(p => {
            const d    = data[p.id]
            const tone = !p.configured ? 'idle' : d && !d.ok ? (isNotConfigured(d.error, d.code) ? 'idle' : 'bad') : d ? (d.tone ?? 'good') : 'idle'
            const autoWord = !p.configured ? autoConnectWord(p.id, auto) : null
            return (
              <article key={p.id} className={styles.card} style={{ padding: 0 }}>
                {/* Severity stripe — state readable before any text is parsed. */}
                <span className="absolute left-0 top-0 h-full w-[2px]" style={{ background: TONE[tone] }} />

                <div className="flex items-start gap-3 px-5 pb-4 pt-5">
                  <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-md border text-lg"
                    style={{ borderColor: 'var(--border-strong)', background: 'var(--ground-deep)' }}>{p.icon}</span>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <h2 className="truncate font-display text-[20px] font-semibold leading-tight" style={{ color: 'var(--text-bright)' }}>{p.name}</h2>
                    </div>
                    <p className="mt-1 text-sm leading-snug" style={{ color: 'var(--text-muted)' }}>{p.description}</p>
                  </div>
                </div>

                <div className="px-5">
                  {p.configured && p.hasDetail ? (
                    <Link href={`/plugins/${p.id}`} className="block transition-opacity hover:opacity-90">
                      <Preview data={d} loading={!!busy[p.id]} configured={p.configured} />
                    </Link>
                  ) : (
                    <Preview data={d} loading={!!busy[p.id]} configured={p.configured} />
                  )}
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-2 border-t px-5 py-3.5" style={{ borderColor: BORDER }}>
                  <span className="font-mono text-[11px]" style={{ color: TONE[tone] }}>
                    <span aria-hidden>● </span>{autoWord ? autoWord.word : !p.configured
                      ? `needs ${p.needs || p.missing.join(' and ') || 'setting up'}`
                      : d && !d.ok ? (isNotConfigured(d.error, d.code) ? 'not set up' : 'unreachable')
                      : d ? 'connected' : 'idle'}
                  </span>

                  {p.configured && readAt[p.id] && (
                    <span key={tick} className="font-mono text-[11px]" style={{ color: 'var(--text-dimmer)' }}>{readAgo(readAt[p.id])}</span>
                  )}

                  <div className="ml-auto flex items-center gap-2">
                    {p.configured && p.hasDetail && (
                      <Link href={`/plugins/${p.id}`}
                        className={styles.btn} style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none', color: ACCENT, borderColor: ACCENT }}>
                        Open in full
                      </Link>
                    )}
                    {p.configured && (
                      <button onClick={() => readOne(p.id)} disabled={busy[p.id]}
                        className={styles.btn}>
                        Refresh
                      </button>
                    )}
                    {setupAction(p, autoWord)}
                  </div>
                </div>
              </article>
            )
          })}
        </div>

        {/* Plug-ins not set up are one compact row each, so a page of empty cards does not bury the ones that work. */}
        {plugins.some(p => !p.configured) && (
          <details className={styles.card} style={{ padding: 0 }} open={plugins.every(p => !p.configured)}>
            <summary className="cursor-pointer px-5 py-4 font-display text-[18px] font-semibold" style={{ color: 'var(--text-bright)' }}>
              Available to set up ({plugins.filter(p => !p.configured).length})
              <span className="ml-3 font-sans text-[13px] font-normal" style={{ color: 'var(--text-muted)' }}>nothing here is wrong; connect what you use</span>
            </summary>
            <div className="grid gap-2 border-t p-3" style={{ borderColor: BORDER, gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 340px), 1fr))' }}>
              {plugins.filter(p => !p.configured).map(p => {
                const autoWord = autoConnectWord(p.id, auto)
                return (
                  <div key={p.id} className="flex items-center gap-3 rounded border px-3 py-2.5" style={{ borderColor: 'var(--border-dim)', background: 'var(--ground-deep)' }}>
                    <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded border text-base"
                      style={{ borderColor: 'var(--border-strong)', background: 'var(--ground)' }}>{p.icon}</span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[15px] font-semibold" style={{ color: 'var(--text-bright)' }}>{p.name}</div>
                      <div className="text-[12.5px] leading-snug" style={{ color: 'var(--text-dimmer)' }}>
                        {autoWord ? autoWord.word : `needs ${p.needs || p.missing.join(' and ') || 'setting up'}`}
                      </div>
                    </div>
                    {setupAction(p, autoWord)}
                  </div>
                )
              })}
            </div>
          </details>
        )}

        {/* ── Not built yet ──────────────────────────────────────────────── */}
        {ideas.length > 0 && (
          <Panel title="Not built yet" sub={`${ideas.length} ideas`}
            actions={
              <a href={requestUrl(repo)} target="_blank" rel="noreferrer" className={styles.btn}
                style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none', color: ACCENT, borderColor: ACCENT }}>
                Suggest something else →
              </a>
            }>
            <p className="mb-5 text-[15px] leading-relaxed" style={{ color: 'var(--text-soft)', maxWidth: 680, margin: '0 0 16px' }}>
              Ideas, not promises — nothing here is scheduled. Asking is what moves one up. The button
              opens a pre-filled issue on GitHub in your browser; HyperProx holds no token and posts
              nothing on your behalf.
            </p>

            <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill,minmax(min(100%,300px),1fr))' }}>
              {ideas.map(i => (
                <article key={i.slug} className="flex flex-col rounded-lg border p-5"
                  style={{ background: 'var(--ground-deep)', borderColor: 'var(--border-soft)' }}>
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <h3 className="font-display text-[20px] font-semibold leading-tight" style={{ color: 'var(--text-bright)', margin: 0 }}>{i.name}</h3>
                    <span className={styles.tag}>{i.category}</span>
                  </div>
                  <p className="mb-4 text-sm leading-relaxed" style={{ color: 'var(--text-muted)' }}>{i.would}</p>
                  <div className="mt-auto flex items-center gap-2">
                    <a href={requestUrl(repo, i)} target="_blank" rel="noreferrer" className={styles.btn}
                      style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none', whiteSpace: 'nowrap', flexShrink: 0 }}>
                      Request this
                    </a>
                    {i.api && (
                      <span className="truncate font-mono text-[11px]" style={{ color: 'var(--text-dimmest)' }}>{i.api}</span>
                    )}
                  </div>
                </article>
              ))}
            </div>
          </Panel>
        )}

      {editing && (
        <SettingsDialog plugin={editing} onSave={v => save(v)} onClose={() => setEditing(null)} onDisconnect={() => disconnect(editing)}
          known={findings?.find(f => f.pluginId === 'plex' && f.setting === 'plex_url')?.address ?? null}
          onSignedIn={async r => {
            setEditing(null)
            setNotice(`Plex is set up: ${r.server}, at ${r.url}.${r.note ? ` ${r.note}` : ''}`)
            setFindings(prev => prev ? prev.filter(f => !(f.pluginId === 'plex' && f.setting === 'plex_url')) : prev)
            await load()
            readOne('plex')
          }} />
      )}
    </Page>
  )
}
