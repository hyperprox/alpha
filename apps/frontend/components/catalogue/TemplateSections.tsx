'use client'

// =============================================================================
//  Catalogue sections for what Proxmox installs from: base systems (official container templates and cloud images),
//  TurnKey appliances and your own VM templates, plus the sources that switch each on. Installing any of them opens the
//  same install form the rest of HyperProx creates guests with (naming rule, placement, vault); managing the downloaded
//  files is on the Storage page and turning a VM into a template is on the guest.
// =============================================================================

import { useCallback, useEffect, useState } from 'react'
import { atLeast, apiJson, failureText } from '@/lib/api'
import { useSession } from '@/lib/session'
import { Panel, Pill, styles } from '@/components/visual/kit'
import { ContainerTab } from '@/components/templates/ContainerTab'
import { CloudTab } from '@/components/templates/CloudTab'
import { VmTab } from '@/components/templates/VmTab'
import { CreateWizard } from '@/components/templates/CreateWizard'
import type { Tile } from '@/lib/templates'
import { usePluginRequests } from '@/lib/plugin-requests'

export interface Sources { proxmox: boolean; turnkey: boolean; own: boolean; community: false }
type Fit = NonNullable<Tile['fit']>

const SOURCE_ROWS: Array<{ key: 'proxmox' | 'turnkey' | 'own'; label: string; sub: string }> = [
  { key: 'proxmox', label: 'Proxmox official', sub: 'System images (Debian, Ubuntu, Alpine, Rocky and more) and the official cloud images.' },
  { key: 'turnkey', label: 'TurnKey', sub: 'TurnKey appliances from Proxmox\'s own appliance list.' },
  { key: 'own', label: 'Your templates', sub: 'The VM templates in your cluster, ready to clone.' },
]

/** Which section an address asks for: #base-systems, #turnkey, #your-templates or ?section=base|turnkey|yours (old links). */
export function sectionFromLocation(hash: string, search: string): string | null {
  const h = hash.replace(/^#/, '')
  if (['base-systems', 'turnkey', 'your-templates'].includes(h)) return h
  const q = new URLSearchParams(search).get('section')
  return q === 'base' ? 'base-systems' : q === 'turnkey' ? 'turnkey' : q === 'yours' ? 'your-templates' : null
}

const H2 = { margin: 0, fontSize: 15, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-muted)', fontWeight: 600 } as const

export function TemplateSections() {
  const { role } = useSession()
  const admin = atLeast(role, 'admin')
  const [sources, setSources] = useState<Sources | null>(null)
  const [msg, setMsg] = useState('')
  const [wiz, setWiz] = useState<{ kind: 'ct' | 'vm'; source: string; name: string; fit?: Fit } | null>(null)
  const [stamp, setStamp] = useState(0)
  const requests = usePluginRequests()
  const [checking, setChecking] = useState(false)
  const [news, setNews] = useState<{ notes: Array<{ at: string; text: string }>; lastRun: string | null; lastOk: string | null; lastError: string | null; errorKind: 'auth' | 'other' | null; waiting: boolean; node: string | null; shortlist: string[]; removed: Array<{ name: string }> } | null>(null)

  const loadSources = useCallback(async () => {
    const r = await apiJson('/api/templates/sources')
    if (r.ok) setSources(r.body.data.sources)
  }, [])
  useEffect(() => { if (admin) void loadSources() }, [admin, loadSources])
  const loadNews = useCallback(async () => { const r = await apiJson('/api/templates/news'); if (r.ok) setNews(r.body.data) }, [])
  useEffect(() => { if (admin) void loadNews() }, [admin, loadNews])
  const checkNow = async () => {
    setChecking(true)
    try { await apiJson('/api/templates/news/check', 'POST', {}); await loadNews() } finally { setChecking(false) }
  }

  useEffect(() => {
    if (!sources || typeof window === 'undefined') return
    const id = sectionFromLocation(window.location.hash, window.location.search)
    if (id) setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 400)
  }, [sources])

  const toggle = async (key: 'proxmox' | 'turnkey' | 'own') => {
    if (!sources) return
    setMsg('')
    const r = await apiJson('/api/templates/sources', 'POST', { [key]: !sources[key] })
    if (r.ok) setSources(r.body.data.sources)
    else if (r.code !== 'confirm_cancelled') setMsg(failureText(r.body?.error ?? 'The sources could not be saved.'))
  }

  if (!admin || !sources) return null
  const scrollTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  return (
    <div style={{ display: 'grid', gap: 24, marginTop: 8 }}>
      <Panel title="Catalogue sources" sub="where base systems and templates come from">
        <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 8 }}>
          {SOURCE_ROWS.map(r => (
            <li key={r.key}>
              <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', minHeight: 44 }}>
                <input type="checkbox" checked={sources[r.key]} onChange={() => void toggle(r.key)} style={{ width: 20, height: 20, marginTop: 2 }} />
                <span><strong style={{ color: 'var(--text-bright)' }}>{r.label}</strong><br /><span style={{ fontSize: 13, color: 'var(--text-muted)' }}>{r.sub}</span></span>
              </label>
            </li>
          ))}
          <li>
            <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', minHeight: 44, opacity: 0.6 }}>
              <input type="checkbox" checked={false} disabled style={{ width: 20, height: 20, marginTop: 2 }} />
              <span><strong style={{ color: 'var(--text-bright)' }}>Community collections</strong> <Pill>planned, off</Pill><br />
                <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>Collections other people publish. Not built yet: when it is, each collection will be read and reviewed by you before anything in it can be installed.</span></span>
            </label>
          </li>
        </ul>
        {msg && <p role="alert" style={{ color: 'var(--crit)', fontSize: 13 }}>{msg}</p>}
        <div className={styles.row} style={{ gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
          {sources.proxmox && <button type="button" className={styles.btn} onClick={() => scrollTo('base-systems')}>Base systems</button>}
          {sources.turnkey && <button type="button" className={styles.btn} onClick={() => scrollTo('turnkey')}>TurnKey</button>}
          {sources.own && <button type="button" className={styles.btn} onClick={() => scrollTo('your-templates')}>Your templates</button>}
        </div>
      </Panel>

      {news && (
        <Panel title="What's new in the Catalogue" sub={news.lastOk ? `last successful check ${new Date(news.lastOk).toLocaleString()}${news.node ? ` on node ${news.node}` : ''}` : 'no successful check yet'}>
          {news.waiting && !news.lastError && <p role="status" style={{ margin: '0 0 8px', color: 'var(--text-muted)', fontSize: 13 }}>Waiting for sign-in, will check after you sign in. Nothing is wrong.</p>}
          {news.lastError && (
            <p role="alert" style={{ margin: '0 0 8px', color: 'var(--warn)', fontSize: 13 }}>
              The last check had a problem: {news.lastError}{' '}
              {news.errorKind === 'auth' && <a href="/settings?tab=proxmox" style={{ color: 'var(--accent)' }}>Open Settings → Proxmox</a>}
            </p>
          )}
          {news.notes.length === 0 && news.removed.length === 0 && !news.lastError && !news.waiting && <p style={{ margin: 0, fontSize: 13, color: 'var(--text-muted)' }}>Nothing new since the last check.</p>}
          <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 4, fontSize: 14 }}>
            {news.notes.slice(0, 6).map((n, i) => <li key={i}>{n.text} <span className="font-mono" style={{ fontSize: 11, color: 'var(--text-dim)' }}>{new Date(n.at).toLocaleDateString()}</span></li>)}
          </ul>
          {news.removed.length > 0 && <p style={{ margin: '8px 0 0', fontSize: 13, color: 'var(--text-muted)' }}>No longer offered by their publisher: {news.removed.map(r => r.name).join(', ')}. Guests made from them are not affected.</p>}
          {news.shortlist.length > 0 && <p style={{ margin: '8px 0 0', fontSize: 13, color: 'var(--text-muted)' }}>Next in line for a full plug-in (most requested, then most popular): {news.shortlist.slice(0, 5).join(', ')}.</p>}
          <div className={styles.row} style={{ gap: 8, marginTop: 12 }}>
            <button type="button" className={styles.btn} disabled={checking} onClick={() => void checkNow()}>{checking ? 'Checking…' : 'Check now'}</button>
          </div>
        </Panel>
      )}

      <div key={stamp} style={{ display: 'grid', gap: 24 }}>
        {sources.proxmox && (
          <section id="base-systems" aria-label="Base systems" style={{ display: 'grid', gap: 14, scrollMarginTop: 80 }}>
            <h2 className="font-display" style={H2}>Base systems</h2>
            <p style={{ margin: 0, fontSize: 13, color: 'var(--text-muted)' }}>Official Proxmox container templates, and cloud images for VMs with cloud-init. Installing one opens the same form as an app: node, ID and address from your naming rule, size, and the login kept in the vault.</p>
            <ContainerTab canWrite only={['system', 'mail']} onCreate={(volid, t) => setWiz({ kind: 'ct', source: volid, name: t.name })} />
            <h3 className="font-display" style={{ ...H2, fontSize: 13 }}>Cloud images (for VMs)</h3>
            <CloudTab canWrite onDeploy={() => scrollTo('your-templates')} />
          </section>
        )}
        {sources.turnkey && (
          <section id="turnkey" aria-label="TurnKey" style={{ display: 'grid', gap: 14, scrollMarginTop: 80 }}>
            <h2 className="font-display" style={H2}>TurnKey</h2>
            <p style={{ margin: 0, fontSize: 13, color: 'var(--text-muted)' }}>Ready-made appliances (WordPress, Nextcloud, GitLab and more). The ones HyperProx has a plug-in for are connected after the install; every other appliance gets the <a href="/plugins/turnkey" style={{ color: 'var(--accent)' }}>TurnKey appliance panel</a>.</p>
            <ContainerTab canWrite requests={requests} only={['turnkey']} onCreate={(volid, t) => setWiz({ kind: 'ct', source: volid, name: t.name, fit: t.fit })} />
          </section>
        )}
        {sources.own && (
          <section id="your-templates" aria-label="Your templates" style={{ display: 'grid', gap: 14, scrollMarginTop: 80 }}>
            <h2 className="font-display" style={H2}>Your templates</h2>
            <p style={{ margin: 0, fontSize: 13, color: 'var(--text-muted)' }}>Your own VM templates. To make one, open a stopped VM under Guests and choose Convert to template.</p>
            <VmTab canWrite onClone={t => setWiz({ kind: 'vm', source: String(t.vmid), name: t.name || `template ${t.vmid}` })} />
          </section>
        )}
      </div>
      {wiz && <CreateWizard kind={wiz.kind} source={wiz.source} sourceName={wiz.name} fit={wiz.fit} onClose={() => { setWiz(null); setStamp(x => x + 1) }} />}
    </div>
  )
}
