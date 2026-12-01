'use client'

// =============================================================================
//  HyperProx — Deck
//  A terminal for every host on the cluster, plus anything else you add.
//
//  Panes stay mounted when you switch tabs. Hiding a pane rather than
//  unmounting it is what keeps the socket — and the scrollback — alive; the
//  work itself is in tmux on the host either way.
// =============================================================================

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { TerminalPane, type PaneState } from '@/components/terminal/TerminalPane'
import { AddHostDialog, ConnectDialog, SaveLayoutDialog, type CredentialDraft } from '@/components/terminal/TerminalDialogs'
import { HostPalette, type PaletteRemote } from '@/components/terminal/HostPalette'
import { RemoteAccessDialog, type RemoteAccessTarget } from '@/components/terminal/RemoteAccessDialog'
import { HostKeyPanel, type HostKeyChange } from '@/components/terminal/HostKeyPanel'
import { useSession } from '@/lib/session'
import { atLeast, failureText } from '@/lib/api'
import { askConfirm } from '@/lib/confirm-bus'
import { alpha } from '@/lib/theme'
import { styles } from '@/components/visual/kit'
import { PopPanel } from '@/components/Popover'
import { NodeLoginAction } from '@/components/vault/NodeLoginAction'

interface TerminalHost {
  id: string; name: string; vmid: number; node: string
  type: 'lxc' | 'qemu' | 'manual' | 'node'; status: string
  ip: string | null; port?: number; hasCredential: boolean
  source: 'cluster' | 'manual' | 'plugin' | 'remote'
  tmux?: boolean
  hint?: string
  remote?: { clusterId: string; clusterName: string; access: boolean }
}

interface RemoteCluster extends PaletteRemote {
  hosts: Array<{ id: string; name: string; vmid: number; node: string; type: 'node' | 'lxc' | 'qemu'; status: string; access: boolean; hint?: string }>
}

interface AttachInfo {
  persistent: boolean; session?: string
  hostKeyLearned?: boolean; fingerprint?: string
}

interface TmuxSession {
  name: string; windows: number; attached: number; created: number; activity: number
}

function ago(epoch: number): string {
  if (!epoch) return ''
  const s = Math.max(0, Math.floor(Date.now() / 1000) - epoch)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return `${Math.floor(s / 86400)} d ago`
}

interface Session {
  key:     string          // unique per tab, so one host can be opened twice
  tmux:    string          // tmux session on the host — distinct per pane
  host:    TerminalHost
  address: string
  port:    number
  attempt: number
  state:   PaneState
  detail?: string
  attach:  AttachInfo | null
  /** The host offered a different key from the pinned one; the panel checks it with Proxmox. */
  hostKey?: HostKeyChange | null
}

const BORDER = 'var(--border)'
const ACCENT = 'var(--accent)'

const STATE_STYLE: Record<PaneState, { label: string; color: string; dot: string }> = {
  idle:       { label: 'No session',   color: 'var(--text-dim)', dot: 'var(--text-dimmer)' },
  connecting: { label: 'Connecting',   color: 'var(--warn)', dot: 'var(--warn)' },
  ready:      { label: 'Connected',    color: 'var(--good)', dot: 'var(--good)' },
  closed:     { label: 'Disconnected', color: 'var(--text-muted)', dot: 'var(--text-dim)' },
  error:      { label: 'Failed',       color: 'var(--crit)', dot: 'var(--crit)' },
}

type ViewMode = 'tabs' | 'cols' | 'rows' | 'grid'

interface SavedLayout {
  id: string; name: string; view: ViewMode
  panes: Array<{ hostId: string; name: string; address: string; port: number }>
}

// How each mode arranges the open panes. Every pane is live in all of them —
// only `tabs` hides the inactive ones.
const GRID: Record<ViewMode, React.CSSProperties> = {
  tabs: { display: 'block' },
  cols: { display: 'grid', gridAutoFlow: 'column', gridAutoColumns: 'minmax(0, 1fr)' },
  rows: { display: 'grid', gridAutoFlow: 'row',    gridAutoRows:    'minmax(0, 1fr)' },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gridAutoRows: 'minmax(0, 1fr)' },
}

const VIEW_LABEL: Record<ViewMode, string> = {
  tabs: 'One at a time',
  cols: 'Side by side',
  rows: 'Stacked',
  grid: 'Grid',
}

function ViewIcon({ mode }: { mode: ViewMode }) {
  const common = { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, width: 13, height: 13 }
  if (mode === 'tabs') return <svg {...common}><rect x="1.5" y="3.5" width="13" height="9" rx="1" /><path d="M1.5 6.5h13" /></svg>
  if (mode === 'cols') return <svg {...common}><rect x="1.5" y="2.5" width="13" height="11" rx="1" /><path d="M8 2.5v11" /></svg>
  if (mode === 'rows') return <svg {...common}><rect x="1.5" y="2.5" width="13" height="11" rx="1" /><path d="M1.5 8h13" /></svg>
  return <svg {...common}><rect x="1.5" y="2.5" width="13" height="11" rx="1" /><path d="M8 2.5v11M1.5 8h13" /></svg>
}

let tabSeq = 0

export default function TerminalPage() {
  const { role } = useSession()
  const admin = atLeast(role, 'admin')
  const [hosts,     setHosts]     = useState<TerminalHost[]>([])
  const [loading,   setLoading]   = useState(true)
  const [notice,    setNotice]    = useState<string | null>(null)
  const [palette,   setPalette]   = useState(false)
  // Two 80-column shells side by side on a phone is two unreadable shells. The
  // panes stay connected either way; this only decides what is shown.
  const [narrow,    setNarrow]    = useState(false)
  const [hasShared, setHasShared] = useState(false)

  // Connected remote servers, each under its own heading. Read again whenever the palette opens, the window regains
  // focus and once a minute, so a server added or removed elsewhere appears or goes without a reload.
  const [remotes,    setRemotes]    = useState<RemoteCluster[]>([])
  const [accessFor,  setAccessFor]  = useState<RemoteAccessTarget | null>(null)
  const loadRemotes = useCallback(async (fresh = false) => {
    try {
      const res = await fetch(`/api/terminal/remote-clusters${fresh ? '?fresh=1' : ''}`).then(r => r.json())
      if (res.success) setRemotes(res.data)
    } catch { /* the remote list is read again shortly; the home hosts never wait for it */ }
  }, [])
  useEffect(() => {
    void loadRemotes()
    const t = setInterval(() => void loadRemotes(), 60_000)
    const f = () => void loadRemotes()
    window.addEventListener('focus', f)
    return () => { clearInterval(t); window.removeEventListener('focus', f) }
  }, [loadRemotes])
  const remoteHosts: TerminalHost[] = useMemo(() => remotes.flatMap(r => r.hosts.map(h => ({
    id: h.id, name: h.name, vmid: h.vmid, node: h.node, type: h.type, status: h.status, ip: null, hasCredential: h.access,
    source: 'remote' as const, hint: h.hint, tmux: h.type === 'node', remote: { clusterId: r.id, clusterName: r.name, access: h.access },
  }))), [remotes])
  const allHosts = useMemo(() => [...hosts, ...remoteHosts], [hosts, remoteHosts])
  useEffect(() => { if (palette) void loadRemotes() }, [palette, loadRemotes])

  const [sessions,  setSessions]  = useState<Session[]>([])
  const [activeKey, setActiveKey] = useState<string | null>(null)

  const [credentialFor, setCredentialFor] = useState<TerminalHost | null>(null)
  const [addingHost,    setAddingHost]    = useState(false)

  const [view,          setView]          = useState<ViewMode>('tabs')
  const [layouts,       setLayouts]       = useState<SavedLayout[]>([])
  const [savingLayout,  setSavingLayout]  = useState(false)
  const [layoutMenu,    setLayoutMenu]    = useState(false)
  const layoutBtn = useRef<HTMLButtonElement>(null)
  const tmuxBtn = useRef<HTMLButtonElement>(null)

  const active = sessions.find(s => s.key === activeKey) ?? null

  // -- Load -------------------------------------------------------------------
  const load = useCallback(async () => {
    try {
      const [hostRes, credRes] = await Promise.all([
        fetch('/api/terminal/hosts').then(r => r.json()),
        fetch('/api/terminal/credentials').then(r => r.json()),
      ])
      if (!hostRes.success) throw new Error(hostRes.error ?? 'The host list could not be loaded')
      setHosts(hostRes.data)
      setHasShared(!!credRes?.data?.shared)
      setNotice(null)
    } catch (e: any) {
      setNotice(failureText(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  const loadLayouts = useCallback(async () => {
    try {
      const res = await fetch('/api/terminal/layouts').then(r => r.json())
      if (res.success) setLayouts(res.data)
    } catch { /* the layout list is a convenience, never a blocker */ }
  }, [])
  useEffect(() => { loadLayouts() }, [loadLayouts])

  // ?open=<host id> — how Infrastructure's Console button lands here.
  // Read from location rather than useSearchParams: the latter forces this
  // statically-rendered page into a Suspense boundary and fails the build.
  const [pendingOpen, setPendingOpen] = useState<string | null>(null)
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('open')
    if (id) {
      setPendingOpen(id)
      window.history.replaceState({}, '', '/terminal')
    }
  }, [])

  useEffect(() => {
    if (!pendingOpen || !hosts.length) return
    const host = hosts.find(h => h.id === pendingOpen)
    setPendingOpen(null)
    if (!host) return setNotice(`No host on this cluster matches "${pendingOpen}".`)
    open(host)
  // `open` is recreated each render; depending on it would re-fire this.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingOpen, hosts])

  // -- Sessions ---------------------------------------------------------------
  const patch = useCallback((key: string, fields: Partial<Session>) => {
    setSessions(prev => prev.map(s => (s.key === key ? { ...s, ...fields } : s)))
  }, [])

  // Two panes on one host must not share a tmux session — tmux mirrors every
  // attached client and sizes to the smallest, so they would show the same
  // shell and fight over the window.
  const nextTmuxName = (hostId: string, current: Session[]) => {
    const used = new Set(current.filter(x => x.host.id === hostId).map(x => x.tmux))
    for (let i = 1; i < 50; i++) {
      const name = i === 1 ? 'terminal' : `terminal-${i}`
      if (!used.has(name)) return name
    }
    return `terminal-${Date.now() % 10000}`
  }

  const openSession = (host: TerminalHost, address: string, port: number, tmuxName?: string) => {
    const key = `${host.id}#${++tabSeq}`
    setSessions(prev => [...prev, {
      key, tmux: tmuxName ?? nextTmuxName(host.id, prev), host, address, port,
      attempt: 1, state: 'connecting', attach: null,
    }])
    setActiveKey(key)
  }

  const open = (host: TerminalHost) => {
    if (host.source === 'remote') {
      // No login to type: a remote's access is its own key. Without it the row offers the setup, right here.
      if (!host.hasCredential) {
        if (!admin) return setNotice(`Terminal access for ${host.remote?.clusterName} is not set up yet. An admin can set it up from the host list.`)
        return setAccessFor({ clusterId: host.remote!.clusterId, clusterName: host.remote!.clusterName, node: host.node, mode: 'setup' })
      }
      const again = sessions.find(s => s.host.id === host.id)
      if (again) return setActiveKey(again.key)
      return openSession(host, host.remote?.clusterName ?? '', 22)
    }
    if (!host.hasCredential || !host.ip) return setCredentialFor(host)

    // Clicking a host you already have open focuses that tab rather than
    // stacking duplicates; a second one is still available from the tab bar.
    const existing = sessions.find(s => s.host.id === host.id)
    if (existing) return setActiveKey(existing.key)

    openSession(host, host.ip, host.port ?? 22)
  }

  const closeSession = (key: string) => {
    setSessions(prev => {
      const next = prev.filter(s => s.key !== key)
      if (key === activeKey) setActiveKey(next.length ? next[next.length - 1].key : null)
      return next
    })
  }

  // -- Credentials & hosts ----------------------------------------------------
  const saveCredential = async (draft: CredentialDraft) => {
    const address = draft.address
    const host = credentialFor!
    const res = await fetch(`/api/terminal/credentials/${encodeURIComponent(host.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(draft),
    }).then(r => r.json())

    if (!res.success) return setNotice(res.error)
    setCredentialFor(null)
    await load()
    openSession({ ...host, ip: address, hasCredential: true }, address, draft.port)
  }

  const forgetCredential = async (host: TerminalHost) => {
    if (!(await askConfirm({ summary: `Forget the saved login for ${host.name}? You will be asked for it again next time.` }))) return
    const res = await fetch(`/api/terminal/credentials/${encodeURIComponent(host.id)}`, { method: 'DELETE' })
      .then(r => r.json())
    if (!res.success) return setNotice(res.error)
    setNotice(`Saved login for ${host.name} removed.`)
    await load()
  }

  // The old manual path: clear the pin, so the next connect learns whatever answers. Admins only, behind a
  // confirm, and audited. A changed key is normally handled by the host key panel instead.
  const forgetHostKey = async (session: Session) => {
    const pin = `${session.address}:${session.port}`
    if (!(await askConfirm({ summary: `Clear the pinned key for ${pin}? The next connection will accept whatever key answers there, unchecked.` }))) return
    const res = await fetch(`/api/terminal/hostkeys/${encodeURIComponent(pin)}`, { method: 'DELETE' })
      .then(r => r.json())
    if (!res.success) return setNotice(res.error)
    setNotice(`Pinned host key for ${pin} cleared — it will be learned again on the next connect.`)
  }

  const addHost = async (h: { name: string; address: string; port: number }) => {
    const res = await fetch('/api/terminal/manual-hosts', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(h),
    }).then(r => r.json())
    setAddingHost(false)
    if (!res.success) return setNotice(res.error)
    await load()
  }

  const removeHost = async (host: TerminalHost) => {
    if (!(await askConfirm({ summary: `Remove ${host.name} from the list of hosts? Its saved login goes with it.` }))) return
    const res = await fetch(`/api/terminal/manual-hosts/${encodeURIComponent(host.id)}`, { method: 'DELETE' })
      .then(r => r.json())
    if (!res.success) return setNotice(res.error)
    sessions.filter(s => s.host.id === host.id).forEach(s => closeSession(s.key))
    await load()
  }

  // -- Persistence ------------------------------------------------------------
  const [enabling, setEnabling] = useState(false)

  const enablePersistence = async (sess: Session) => {
    setEnabling(true)
    setNotice(`Installing tmux on ${sess.host.name}…`)
    try {
      const res = await fetch(`/api/terminal/hosts/${encodeURIComponent(sess.host.id)}/enable-persistence`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host: sess.address, port: sess.port }),
      }).then(r => r.json())

      if (!res.success) return setNotice(res.error)
      setNotice(res.data.message)
      // Reconnecting is what actually picks tmux up — the running shell was
      // started without it.
      patch(sess.key, { attempt: sess.attempt + 1, attach: null })
    } catch (e: any) {
      setNotice(failureText(e))
    } finally {
      setEnabling(false)
    }
  }

  // -- Existing tmux sessions on the host --------------------------------------
  // Opening one of these in its own pane is how you reach a build or a console
  // left running elsewhere, without nesting tmux inside this pane's tmux.
  const [tmuxMenu, setTmuxMenu] = useState<{ key: string; loading: boolean; items: TmuxSession[]; error?: string } | null>(null)

  const listTmux = async (sess: Session) => {
    if (tmuxMenu?.key === sess.key) return setTmuxMenu(null)
    setTmuxMenu({ key: sess.key, loading: true, items: [] })
    try {
      const res = await fetch(`/api/terminal/hosts/${encodeURIComponent(sess.host.id)}/tmux-sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host: sess.address, port: sess.port }),
      }).then(r => r.json())
      if (!res.success) return setTmuxMenu({ key: sess.key, loading: false, items: [], error: res.error })
      setTmuxMenu({ key: sess.key, loading: false, items: res.data })
    } catch (e: any) {
      setTmuxMenu({ key: sess.key, loading: false, items: [], error: failureText(e) })
    }
  }

  // A session opened from here is an ordinary pane, so it takes part in the same
  // split views as panes on different servers. From one-at-a-time view it opens
  // side by side with the pane you came from, which is what reaching for a
  // second session nearly always means.
  const attachTmux = (sess: Session, name: string) => {
    setTmuxMenu(null)
    const shown = sessions.find(x => x.host.id === sess.host.id && x.tmux === name)
    if (shown) return setActiveKey(shown.key)
    openSession(sess.host, sess.address, sess.port, name)
    if (view === 'tabs') setView('cols')
  }

  // Every session on the host at once: a build, a world server and an auth
  // server watched together. Two panes sit side by side; three or more go to a grid.
  const attachAllTmux = (sess: Session, items: TmuxSession[]) => {
    setTmuxMenu(null)
    const shown = new Set(sessions.filter(x => x.host.id === sess.host.id).map(x => x.tmux))
    const missing = items.filter(t => !shown.has(t.name))
    missing.forEach(t => openSession(sess.host, sess.address, sess.port, t.name))
    const total = shown.size + missing.length
    setView(total > 2 ? 'grid' : 'cols')
  }

  // -- Layouts ----------------------------------------------------------------
  const saveLayout = async (name: string) => {
    setSavingLayout(false)
    if (!name) return
    const res = await fetch('/api/terminal/layouts', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name, view,
        panes: sessions.map(x => ({
          hostId: x.host.id, name: x.host.name, address: x.address, port: x.port,
        })),
      }),
    }).then(r => r.json())
    if (!res.success) return setNotice(res.error)
    setNotice(`Layout "${name}" saved.`)
    loadLayouts()
  }

  const applyLayout = (layout: SavedLayout) => {
    setLayoutMenu(false)
    const opened: Session[] = layout.panes.map(pane => {
      // Prefer the live host record — its status and name may have moved on —
      // but keep the pane if the guest is gone, rather than silently dropping it.
      const live = allHosts.find(h => h.id === pane.hostId)
      const host: TerminalHost = live ?? {
        id: pane.hostId, name: pane.name, vmid: 0, node: 'unknown',
        type: 'manual', status: 'unknown', ip: pane.address,
        hasCredential: true, source: 'manual',
      }
      return {
        key: `${host.id}#${++tabSeq}`, host,
        address: pane.address, port: pane.port,
        attempt: 1, state: 'connecting' as PaneState, attach: null,
        tmux: 'terminal',
      }
    })
    // Restored panes on the same host still need distinct sessions.
    const seen = new Map<string, number>()
    for (const o of opened) {
      const n = (seen.get(o.host.id) ?? 0) + 1
      seen.set(o.host.id, n)
      o.tmux = n === 1 ? 'terminal' : `terminal-${n}`
    }
    setSessions(opened)
    setActiveKey(opened.length ? opened[0].key : null)
    setView(layout.view)
    setNotice(`Opened "${layout.name}" — ${opened.length} pane${opened.length === 1 ? '' : 's'}.`)
  }

  const deleteLayout = async (name: string) => {
    if (!(await askConfirm({ summary: `Delete the saved layout "${name}"?` }))) return
    const res = await fetch(`/api/terminal/layouts/${encodeURIComponent(name)}`, { method: 'DELETE' })
      .then(r => r.json())
    if (!res.success) return setNotice(res.error)
    loadLayouts()
  }

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)')
    const sync = () => setNarrow(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])

  // Ctrl/Cmd-K is the shortcut people already try in a terminal app. Bound on
  // the window rather than a pane, because a focused xterm swallows keys.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPalette(v => !v)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const openIds = new Set(sessions.map(s => s.host.id))
  const s = active ? STATE_STYLE[active.state] : null

  return (
    <div className="flex h-full">
      {/* ---- Panes ---------------------------------------------------------- */}
      <section className="flex min-w-0 flex-1 flex-col">
        {/* Tab bar, once a pane is open: it is also where hosts are opened
            from — the left-hand host column it replaces was a second menu
            stacked against the app's own. */}
        {sessions.length > 0 && (
        <div className="flex flex-shrink-0 items-stretch overflow-x-auto border-b"
          style={{ borderColor: 'var(--border-strong)', background: 'linear-gradient(180deg, var(--surface-hi), var(--ground-deep))', height: 40 }}>
          {sessions.map(sess => {
              const isActive = sess.key === activeKey
              const st = STATE_STYLE[sess.state]
              return (
                <div key={sess.key}
                  className="group flex flex-shrink-0 items-center gap-2 border-r pl-3 pr-1.5 transition-colors"
                  style={{
                    borderColor: BORDER,
                    background:  isActive ? 'var(--surface)' : 'transparent',
                    boxShadow:   isActive ? `inset 0 -2px 0 ${ACCENT}, 0 0 14px -6px ${ACCENT}` : 'none',
                  }}>
                  <button onClick={() => setActiveKey(sess.key)} className="flex items-center gap-2 py-2">
                    <span className="h-1.5 w-1.5 rounded-full" style={{ background: st.dot }} />
                    <span className="sr-only">{st.label}</span>
                    <span className="font-mono text-[12px]" style={{ color: isActive ? ACCENT : 'var(--text-muted)' }}>
                      {sess.host.name}
                    </span>
                  </button>
                  <button onClick={() => closeSession(sess.key)} title="Close this pane"
                    className="flex h-5 w-5 items-center justify-center rounded opacity-0 transition-opacity hover:bg-hover group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                    style={{ color: 'var(--text-dim)' }}>
                    <svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2}>
                      <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
                    </svg>
                  </button>
              </div>
            )
          })}

          <button
            onClick={() => setPalette(true)}
            title="Open a terminal   (Ctrl/⌘ K)"
            className="flex flex-shrink-0 items-center gap-1.5 px-3 transition-colors hover:bg-hover"
            style={{ color: 'var(--text-dim)' }}>
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.8}>
              <path d="M8 3v10M3 8h10" strokeLinecap="round" />
            </svg>
                      </button>

          <div className="ml-auto flex flex-shrink-0 items-center px-3 font-mono text-[10px]" style={{ color: 'var(--text-faint)' }}>
            {loading ? 'loading…' : `${hosts.length} hosts · ${sessions.length} open`}
          </div>
        </div>
        )}

        {/* Header for the active pane */}
        <header className="flex flex-shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1.5 sm:gap-3 sm:px-4"
          style={{ minHeight: 52, borderColor: 'var(--border-strong)', background: 'linear-gradient(135deg, var(--surface), var(--surface-hi))' }}>
          {active && s ? (
            <>
              <div className="min-w-0">
                <div className="flex items-baseline gap-2">
                  <span className="truncate font-display text-[20px] font-semibold" style={{ color: 'var(--text-bright)' }}>{active.host.name}</span>
                  <span className="font-mono text-[11px]" style={{ color: 'var(--text-dimmer)' }}>
                    {active.address}:{active.port}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 pt-0.5">
                  <span className="h-1.5 w-1.5 rounded-full" style={{ background: s.dot }} />
                  <span className="font-mono text-[11px]" style={{ color: s.color }}>{s.label}</span>
                  {active.detail && <span className="text-[12px]" style={{ color: 'var(--text-dimmer)' }}>· {active.detail}</span>}
                </div>
              </div>

              <div className="ml-auto flex flex-wrap items-center gap-2">
                {active.attach?.persistent && (
                  <span className="rounded px-2 py-1 font-mono text-[10.5px]"
                    style={{ background: 'color-mix(in srgb, var(--accent) 7%, transparent)', color: ACCENT, border: '1px solid color-mix(in srgb, var(--accent) 16%, transparent)' }}
                    title="The shell runs in tmux on the host. Close this tab and it keeps running.">
                    tmux · {active.attach.session}
                  </span>
                )}
                {active.attach?.persistent && active.host.source !== 'remote' && (
                  <div className="relative">
                    <button ref={tmuxBtn} onClick={() => listTmux(active)}
                      title="Sessions already running on this host. Opening one attaches it in its own pane, so tmux is never nested."
                      className={styles.btn}>
                      Sessions
                    </button>
                    {tmuxMenu?.key === active.key && (
                      <PopPanel anchor={tmuxBtn} onClose={() => setTmuxMenu(null)} role="group" label="tmux sessions" className="w-72 rounded border p-1 shadow-lg"
                        style={{ background: 'var(--surface)', borderColor: 'var(--border-strong)' }}>
                        {tmuxMenu.loading && <div className="px-2 py-1.5 text-[13px]" style={{ color: 'var(--text-dim)' }}>reading sessions…</div>}
                        {tmuxMenu.error && <div className="px-2 py-1.5 text-[13px]" style={{ color: 'var(--warn-2)' }}>{tmuxMenu.error}</div>}
                        {!tmuxMenu.loading && !tmuxMenu.error && !tmuxMenu.items.length && (
                          <div className="px-2 py-1.5 text-[13px]" style={{ color: 'var(--text-dim)' }}>No tmux sessions on this host.</div>
                        )}
                        {tmuxMenu.items.length > 1 && (
                          <button onClick={() => attachAllTmux(active, tmuxMenu.items)}
                            className="mb-1 w-full rounded-md border px-2 py-1.5 text-left text-[13px] transition-colors hover:bg-hover"
                            style={{ borderColor: 'var(--border-strong)', color: ACCENT }}>
                            Open all {tmuxMenu.items.length} {tmuxMenu.items.length > 2 ? 'in a grid' : 'side by side'}
                          </button>
                        )}
                        {tmuxMenu.items.map(t => {
                          const here = t.name === active.tmux
                          const open = sessions.some(x => x.host.id === active.host.id && x.tmux === t.name)
                          return (
                            <button key={t.name} onClick={() => attachTmux(active, t.name)} disabled={here}
                              className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left transition-colors hover:bg-hover disabled:cursor-default disabled:hover:bg-transparent">
                              <span className="font-mono text-[12px]" style={{ color: here ? 'var(--text-dim)' : 'var(--text)' }}>
                                {t.name}{here ? ' · this pane' : open ? ' · open' : ''}
                              </span>
                              <span className="font-mono text-[10.5px]" style={{ color: 'var(--text-dimmer)' }}>
                                {t.windows} win · {t.attached ? `${t.attached} attached` : 'detached'} · {ago(t.activity)}
                              </span>
                            </button>
                          )
                        })}
                      </PopPanel>
                    )}
                  </div>
                )}
                {active.attach && !active.attach.persistent && active.host.source !== 'remote' && (
                  <button
                    onClick={() => enablePersistence(active)}
                    disabled={enabling}
                    title="This host has no tmux, so closing the pane ends the session. This installs it."
                    className="rounded px-2.5 py-1 text-[12px] transition-colors hover:opacity-80 disabled:opacity-50"
                    style={{ background: 'color-mix(in srgb, var(--warn) 7%, transparent)', color: 'var(--warn)', border: '1px solid color-mix(in srgb, var(--warn) 16%, transparent)' }}>
                    {enabling ? 'installing tmux…' : 'not persistent — fix'}
                  </button>
                )}
                {admin && (
                  <button onClick={() => forgetHostKey(active)}
                    title="Clear the pinned host key: the next connect accepts whatever key answers, unchecked"
                    className={styles.btn}>
                    Clear host key
                  </button>
                )}
                <button onClick={() => forgetCredential(active.host)}
                  className={styles.btn}>
                  Forget login
                </button>
                <button onClick={() => setCredentialFor(active.host)}
                  className={styles.btn}>
                  Change login
                </button>
                <button onClick={() => patch(active.key, { attempt: active.attempt + 1, attach: null, hostKey: null })}
                  className={`${styles.btn} ${styles.btnPri}`}>
                  Reconnect
                </button>
              </div>
            </>
          ) : (
            // With nothing open there is no tab strip (below), so this bar carries the one "open" control.
            <button onClick={() => setPalette(true)} title="Open a terminal   (Ctrl/⌘ K)"
              className="flex min-w-0 items-center gap-2 text-[14px] transition-colors hover:text-[var(--text)]"
              style={{ color: 'var(--text-dimmer)' }}>
              <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.8} className="flex-shrink-0">
                <path d="M8 3v10M3 8h10" strokeLinecap="round" />
              </svg>
              <span className="truncate">Open a terminal</span>
              <span className="hidden sm:inline" style={{ color: 'var(--text-faint)' }}>Ctrl / ⌘ K</span>
            </button>
          )}

          <div className={`flex items-center gap-2 ${active ? '' : 'ml-auto'}`}>
            {/* View. Every pane stays connected in all four; only `tabs` hides
                the inactive ones. */}
            <div className="hidden rounded border md:flex" style={{ borderColor: 'var(--border-strong)' }}>
              {(['tabs', 'cols', 'rows', 'grid'] as ViewMode[]).map(m => (
                <button key={m} onClick={() => setView(m)} title={VIEW_LABEL[m]}
                  className="flex h-7 w-7 items-center justify-center transition-colors first:rounded-l last:rounded-r hover:bg-hover"
                  style={view === m ? { background: 'color-mix(in srgb, var(--accent) 8%, transparent)', color: ACCENT } : { color: 'var(--text-dim)' }}>
                  <ViewIcon mode={m} />
                </button>
              ))}
            </div>

            <div className="relative">
              <button ref={layoutBtn} onClick={() => setLayoutMenu(v => !v)} aria-haspopup="true" aria-expanded={layoutMenu}
                className={styles.btn} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                Layouts
                <svg width="8" height="8" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2}>
                  <path d="M3 6l5 5 5-5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>

              {layoutMenu && (
                <>
                  <PopPanel anchor={layoutBtn} onClose={() => setLayoutMenu(false)} role="group" label="Layouts" className="w-60 rounded border shadow-2xl"
                    style={{ background: 'var(--surface)', borderColor: 'var(--border-strong)' }}>
                    {layouts.length === 0 && (
                      <p className="px-3 py-3 text-[13px]" style={{ color: 'var(--text-dim)' }}>
                        No saved layouts yet.
                      </p>
                    )}
                    {layouts.map(l => (
                      <div key={l.id} className="group flex items-center border-b last:border-b-0"
                        style={{ borderColor: 'var(--border)' }}>
                        <button onClick={() => applyLayout(l)} className="flex min-w-0 flex-1 flex-col px-3 py-2 text-left">
                          <span className="truncate font-mono text-[12px]" style={{ color: 'var(--text)' }}>{l.name}</span>
                          <span className="font-mono text-[10px]" style={{ color: 'var(--text-dimmer)' }}>
                            {l.panes.length} pane{l.panes.length === 1 ? '' : 's'} · {VIEW_LABEL[l.view] ?? l.view}
                          </span>
                        </button>
                        <button onClick={() => deleteLayout(l.name)} title={`Delete "${l.name}"`}
                          className="mr-2 flex h-5 w-5 flex-shrink-0 items-center justify-center rounded opacity-0 transition-opacity hover:bg-hover group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                          style={{ color: 'var(--text-dim)' }}>
                          <svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2}>
                            <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
                          </svg>
                        </button>
                      </div>
                    ))}
                    <button
                      onClick={() => { setLayoutMenu(false); setSavingLayout(true) }}
                      disabled={!sessions.length}
                      className="w-full border-t px-3 py-2 text-left text-[13px] transition-colors hover:bg-hover disabled:opacity-40"
                      style={{ borderColor: 'var(--border)', color: ACCENT }}>
                      Save current arrangement…
                    </button>
                  </PopPanel>
                </>
              )}
            </div>
          </div>
        </header>

        {active?.attach?.hostKeyLearned && (
          <div className="flex-shrink-0 border-b px-4 py-2 text-[13px]"
            style={{ borderColor: BORDER, background: 'var(--surface-notice)', color: 'var(--text-soft)' }}>
            First connection to this host — its key is now pinned as{' '}
            <span style={{ color: 'var(--text-soft)' }}>{active.attach.fingerprint}</span>. A change will be refused.
          </div>
        )}

        {sessions.length === 0 && (
          <div className="flex flex-shrink-0 flex-wrap items-center gap-3 border-b px-4 py-2 text-[13px]"
            style={{ borderColor: BORDER, background: 'var(--surface-notice)', color: 'var(--text-soft)' }}>
            <span className="flex-1" style={{ minWidth: 220 }}>Updates, VPN and Devices sign in to your nodes with a saved node login. A guest login saved here is not used for them.</span>
            <NodeLoginAction small />
          </div>
        )}

        {notice && (
          <div className="flex flex-shrink-0 items-center gap-3 border-b px-4 py-2 text-[13px]"
            style={{ borderColor: BORDER, background: 'var(--surface-notice)', color: 'var(--text-soft)' }}>
            <span className="flex-1">{notice}</span>
            <button onClick={() => setNotice(null)} style={{ color: 'var(--text-dim)' }}>dismiss</button>
          </div>
        )}

        {/* Every open pane stays mounted; only the active one is shown. */}
        <div
          className="relative flex-1"
          style={{ ...GRID[narrow ? 'tabs' : view], minHeight: 0, background: 'var(--ground)',
                   gap: (narrow || view === 'tabs') ? 0 : 1 }}
        >
          {/* Inline display beats the utility class here: Tailwind's .flex would
              otherwise override [hidden]{display:none} and stack every pane on
              top of the active one. */}
          {sessions.map(sess => (
            <div
              key={sess.key}
              onClick={() => setActiveKey(sess.key)}
              className={(narrow || view === 'tabs') ? 'absolute inset-0 flex-col' : 'flex min-h-0 min-w-0 flex-col overflow-hidden'}
              style={{
                display: (!narrow && view !== 'tabs') || sess.key === activeKey ? 'flex' : 'none',
                outline: !narrow && view !== 'tabs' && sess.key === activeKey ? `1px solid ${alpha(ACCENT, 25)}` : 'none',
                outlineOffset: -1,
              }}
            >
              {!narrow && view !== 'tabs' && (
                <div className="flex flex-shrink-0 items-center gap-2 border-b px-2.5 py-1"
                  style={{ borderColor: BORDER, background: 'var(--surface-raised)' }}>
                  <span className="h-1.5 w-1.5 rounded-full" style={{ background: STATE_STYLE[sess.state].dot }} />
                  <span className="truncate font-mono text-[11px]"
                    style={{ color: sess.key === activeKey ? ACCENT : 'var(--text-muted)' }}>
                    {sess.host.name}
                  </span>
                  <button onClick={e => { e.stopPropagation(); closeSession(sess.key) }} title="Close this pane"
                    className="ml-auto flex h-4 w-4 items-center justify-center rounded hover:bg-hover"
                    style={{ color: 'var(--text-dimmer)' }}>
                    <svg width="8" height="8" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2}>
                      <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
                    </svg>
                  </button>
                </div>
              )}
              <TerminalPane
                host={sess.address}
                hostId={sess.host.id}
                port={sess.port}
                session={sess.tmux}
                tmux={sess.host.tmux !== false}
                attempt={sess.attempt}
                onState={(state, detail) => patch(sess.key, { state, detail })}
                onAttach={attach => patch(sess.key, { attach })}
                onHostKey={hostKey => patch(sess.key, { hostKey })}
                overlay={sess.hostKey ? (
                  <HostKeyPanel
                    hostId={sess.host.id}
                    change={sess.hostKey}
                    onTrusted={message => { setNotice(message); patch(sess.key, { hostKey: null, attempt: sess.attempt + 1, attach: null }) }}
                    onClose={() => patch(sess.key, { hostKey: null })}
                  />
                ) : undefined}
              />
            </div>
          ))}

          {!sessions.length && (
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="max-w-sm px-6 text-center">
                <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-xl border"
                  style={{ borderColor: alpha(ACCENT, 45), color: ACCENT, background: alpha(ACCENT, 8), boxShadow: `0 0 24px -8px ${ACCENT}` }}>
                  <svg width="20" height="20" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4}>
                    <rect x="1" y="2.5" width="14" height="11" rx="1.5" />
                    <path d="M4 6.5l2 1.75-2 1.75M8 10.5h4" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </div>
                <p className="font-display text-[22px] font-bold uppercase" style={{ color: 'var(--text-bright)', letterSpacing: '.06em' }}>
                  Every guest on the cluster is one keystroke away.
                </p>
                <p className="mt-2 text-[15px] leading-relaxed" style={{ color: 'var(--text-soft)' }}>
                  Open as many as you like — panes stay connected in the background,
                  and the work runs in tmux on the host.
                </p>
                <button
                  onClick={() => setPalette(true)}
                  className={`${styles.btn} ${styles.btnPri} mt-5`}>
                  Open a terminal
                </button>
                <p className="mt-3 font-mono text-[11px]" style={{ color: 'var(--text-dimmest)' }}>or press Ctrl / ⌘ K</p>
              </div>
            </div>
          )}
        </div>
      </section>

      {credentialFor && (
        <ConnectDialog
          hostName={credentialFor.name}
          hostAddress={credentialFor.ip ?? ''}
          hasShared={hasShared}
          onSave={saveCredential}
          onClose={() => setCredentialFor(null)}
        />
      )}
      {palette && (
        <HostPalette
          hosts={allHosts}
          remotes={remotes}
          admin={admin}
          onRemoteAccess={(clusterId, node, mode) => {
            const r = remotes.find(x => x.id === clusterId)
            if (r) setAccessFor({ clusterId, clusterName: r.name, node, mode })
          }}
          openIds={openIds}
          activeHostId={active?.host.id ?? null}
          loading={loading}
          onOpen={open}
          onRemove={removeHost}
          onAddManual={() => setAddingHost(true)}
          onClose={() => setPalette(false)}
        />
      )}
      {accessFor && (
        <RemoteAccessDialog
          target={accessFor}
          onClose={() => setAccessFor(null)}
          onDone={async (message) => { setAccessFor(null); setNotice(message); await loadRemotes(true) }}
        />
      )}
      {addingHost && <AddHostDialog onSave={addHost} onClose={() => setAddingHost(false)} />}
      {savingLayout && (
        <SaveLayoutDialog
          paneCount={sessions.length}
          existing={layouts.map(l => l.name)}
          onSave={saveLayout}
          onClose={() => setSavingLayout(false)}
        />
      )}
    </div>
  )
}
