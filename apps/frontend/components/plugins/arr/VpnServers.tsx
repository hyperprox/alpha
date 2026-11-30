'use client'

// =============================================================================
//  HyperProx — Arr Stack, VPN panel: choose the server and the provider
//
//  Servers: the places the provider offers with port forwarding, nearest first, each with a bar for its measured round
//  trip, the one in use marked, and (admin) a Switch button. Also the live tunnel's own time and speed, and a tip when
//  the place in use is much slower than the best. Providers: every provider Gluetun knows, whether it forwards a port
//  (a warning when it does not), and a short form for a provider's login, which goes to the vault and is never shown
//  again. A switch runs on the server (up to about three minutes) and is put back if it does not hold; this page polls.
//  The login fields are cleared the moment they are sent. Never a VPN login in a URL, a log or the page.
// =============================================================================

import { useCallback, useEffect, useState } from 'react'
import { apiJson } from '@/lib/api'
import { IN_PAGE } from '@/lib/confirm-bus'
import { Pill, rate } from '@/components/visual/kit'
import c from './giveup.module.css'
import b from './better.module.css'
import { ConfirmBox } from './GiveUp'
import { PHASE_WORD, PORT_FORWARD_HELP, PROTOCOL_WORD, latencyBar, msWord, switchConfirm, tipWord, type Protocol, type ProviderList, type ProviderRow, type ServerList, type SwitchJob } from './better-view'

/** The server list for one reading (rendered in tests). */
export function ServersView({ list, canAct, onSwitch, onMeasure, measuring, all, onAll }: {
  list: ServerList; canAct: boolean; onSwitch: (region: string) => void; onMeasure: () => void; measuring?: boolean; all?: boolean; onAll?: () => void
}) {
  const rows = all ? list.rows : list.rows.slice(0, 10)
  const t = list.tunnel
  return (
    <div className={b.servers}>
      {list.tip && canAct && list.switchable && (
        <div className={b.tip} role="status">
          <p>{tipWord(list.tip)}</p>
          <div className={c.row}><button type="button" className={c.primary} onClick={() => onSwitch(list.tip!.region)}>Switch to {list.tip.region}</button></div>
        </div>
      )}
      {t && (
        <div className={b.speeds} aria-label="The tunnel now">
          <span>Through the tunnel: <b>{t.latencyMs !== null ? msWord(t.latencyMs) : '—'}</b></span>
          <span>Download test <b>{t.throughputBps !== null ? rate(t.throughputBps) : '—'}</b></span>
          {t.qbitDownBps !== null && <span>qBittorrent <b>{rate(t.qbitDownBps)}</b></span>}
        </div>
      )}
      {list.unavailable && <p className={c.note} role="status">{list.unavailable}</p>}
      {list.switchNote && <p className={c.note}>{list.switchNote}</p>}
      {rows.length > 0 && (
        <ul className={b.srvList} aria-label={`${list.providerLabel ?? 'Provider'} servers with port forwarding, nearest first`}>
          {rows.map(r => (
            <li key={r.region} className={b.srv} data-current={r.current ? 'yes' : 'no'}>
              <span className={b.srvName}>{r.region}</span>
              <i className={b.srvBar} aria-hidden><u style={{ width: `${latencyBar(r.latencyMs)}%` }} /></i>
              <span className={b.srvMs}>{msWord(r.latencyMs)}</span>
              {r.current ? <Pill tone="good">In use</Pill>
                : canAct && list.switchable ? <button type="button" className={c.ghost} onClick={() => onSwitch(r.region)} aria-label={`Switch to ${r.region}`}>Switch</button> : <span />}
            </li>
          ))}
        </ul>
      )}
      <div className={c.row}>
        {list.rows.length > 10 && onAll && <button type="button" className={c.ghost} onClick={onAll}>{all ? 'Show fewer' : `Show all ${list.rows.length}`}</button>}
        {canAct && <button type="button" className={c.ghost} disabled={measuring} onClick={onMeasure}>{measuring ? 'Measuring…' : 'Re-measure'}</button>}
      </div>
      <p className={c.note}>Time to reach each server from the Arr Stack, the median of three pings. It is the distance, not the speed: a nearby server can still be slow. Measured {new Date(list.measuredAt).toLocaleTimeString()}.</p>
    </div>
  )
}

/** The providers for one reading (rendered in tests). */
export function ProvidersView({ data, canAct, onPick }: { data: ProviderList; canAct: boolean; onPick: (p: ProviderRow) => void }) {
  return (
    <div className={b.servers}>
      <p className={c.note}>{PORT_FORWARD_HELP}</p>
      <ul className={b.srvList} aria-label="Providers">
        {data.providers.map(p => (
          <li key={p.id} className={b.prov} data-current={p.current ? 'yes' : 'no'}>
            <div className={b.provHead}>
              <b>{p.label}</b>
              {p.current && <Pill tone="good">In use</Pill>}
              {p.known && <Pill tone={p.portForward ? 'good' : 'warn'}>{p.portForward ? 'Port forwarding' : 'No port forwarding'}</Pill>}
              {p.protocols.map(x => <Pill key={x}>{PROTOCOL_WORD[x]}</Pill>)}
              {p.login === 'saved' && <Pill>Login saved</Pill>}
            </div>
            {p.warning && <p className={b.provWarn}>{p.warning}</p>}
            {p.note && <p className={c.note}>{p.note}</p>}
            {canAct && p.switchable && !p.current && <div className={c.row}><button type="button" className={c.ghost} onClick={() => onPick(p)}>Use {p.label}…</button></div>}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The short form for a provider: how to connect, the login (cleared once sent), an optional place. */
export function ProviderForm({ p, places, busy, onSave, onSwitch, onCancel }: {
  p: ProviderRow; places: string[]; busy: boolean
  onSave: (protocol: Protocol, values: Record<string, string>) => Promise<boolean>
  onSwitch: (protocol: Protocol, place: string) => void; onCancel: () => void
}) {
  const [protocol, setProtocol] = useState<Protocol>(p.protocols[0] ?? 'openvpn')
  const [values, setValues] = useState<Record<string, string>>({})
  const [place, setPlace] = useState('')
  const [saved, setSaved] = useState(p.login === 'saved')
  const fields = p.fields[protocol] ?? []
  const save = async () => { const ok = await onSave(protocol, values); setValues({}); if (ok) setSaved(true) }
  return (
    <form className={b.provForm} onSubmit={e => { e.preventDefault(); void save() }} autoComplete="off" aria-label={`Use ${p.label}`}>
      <h4>{p.label}</h4>
      {!p.portForward && <p className={b.provWarn}>{p.warning}</p>}
      {p.protocols.length > 1 && (
        <label>How to connect
          <select value={protocol} onChange={e => { setProtocol(e.target.value as Protocol); setSaved(false) }}>{p.protocols.map(x => <option key={x} value={x}>{PROTOCOL_WORD[x]}</option>)}</select>
        </label>
      )}
      {fields.map(f => (
        <label key={f.key}>{f.label}{f.optional ? ' (optional)' : ''}
          <input type={f.secret ? 'password' : 'text'} autoComplete="off" spellCheck={false} value={values[f.key] ?? ''} onChange={e => setValues(v => ({ ...v, [f.key]: e.target.value }))} />
        </label>
      ))}
      <p className={c.note}>The login is kept in the HyperProx vault and is never shown again. Only the settings this provider needs are written to the VPN's settings file, and the old ones are kept for the way back.</p>
      {places.length > 0 && (
        <label>Where (optional)
          <select value={place} onChange={e => setPlace(e.target.value)}><option value="">Let the provider choose</option>{places.map(x => <option key={x} value={x}>{x}</option>)}</select>
        </label>
      )}
      <div className={c.row}>
        <button type="submit" className={c.ghost} disabled={busy || fields.some(f => !f.optional && !(values[f.key] ?? '').trim())}>{saved ? 'Update the saved login' : 'Save the login'}</button>
        <button type="button" className={c.primary} disabled={busy || !saved} onClick={() => onSwitch(protocol, place)}>Switch to {p.label}…</button>
        <button type="button" className={c.ghost} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  )
}

/** The panel section: servers and providers, with the switch flow. `canAct` is the admin role. */
export function VpnChoose({ canAct, current, onDone }: { canAct: boolean; current: string | null; onDone: () => void }) {
  const [list, setList] = useState<ServerList | null>(null)
  const [provs, setProvs] = useState<ProviderList | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [measuring, setMeasuring] = useState(false)
  const [all, setAll] = useState(false)
  const [ask, setAsk] = useState<{ text: string; yes: string; body: Record<string, unknown>; path: string } | null>(null)
  const [job, setJob] = useState<SwitchJob | null>(null)
  const [pick, setPick] = useState<ProviderRow | null>(null)
  const [places, setPlaces] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [tab, setTab] = useState<'servers' | 'providers'>('servers')

  const loadServers = useCallback(async () => {
    const r = await apiJson<{ data: ServerList }>('/api/plugins/arrstack/vpn/servers')
    if (r.ok && r.body?.data) setList(r.body.data)
  }, [])
  const loadProviders = useCallback(async () => {
    const r = await apiJson<{ data: ProviderList }>('/api/plugins/arrstack/vpn/providers')
    if (r.ok && r.body?.data) setProvs(r.body.data)
  }, [])
  useEffect(() => { void loadServers(); void loadProviders() }, [loadServers, loadProviders])

  // While a switch runs, ask how it is going.
  useEffect(() => {
    if (!job || job.phase === 'done') return
    const t = setInterval(async () => {
      const r = await apiJson<{ data: SwitchJob | null }>('/api/plugins/arrstack/vpn/switch')
      if (r.ok && r.body?.data) {
        setJob(r.body.data)
        if (r.body.data.phase === 'done') { void loadServers(); void loadProviders(); onDone() }
      }
    }, 3000)
    return () => clearInterval(t)
  }, [job, loadServers, loadProviders, onDone])

  const measure = async () => {
    setMeasuring(true)
    const r = await apiJson<{ data: ServerList }>('/api/plugins/arrstack/vpn/servers/measure', 'POST', {})
    setMeasuring(false)
    if (!r.ok || !r.body?.data) { setErr(r.error ?? 'The servers could not be measured.'); return }
    setErr(null); setList(r.body.data)
  }
  const start = async () => {
    if (!ask) return
    setBusy(true)
    const r = await apiJson<{ data: SwitchJob }>(ask.path, 'POST', ask.body, IN_PAGE)
    setBusy(false); setAsk(null)
    if (!r.ok || !r.body?.data) { setErr(r.error ?? 'The switch did not start.'); return }
    setErr(null); setPick(null); setJob(r.body.data)
  }
  const saveLogin = async (provider: string, protocol: Protocol, values: Record<string, string>) => {
    setBusy(true)
    const r = await apiJson('/api/plugins/arrstack/vpn/provider/login', 'POST', { provider, protocol, ...values })
    setBusy(false)
    if (!r.ok) { setErr(r.error ?? 'The login could not be saved.'); return false }
    setErr(null); void loadProviders(); return true
  }
  const openPick = async (p: ProviderRow) => {
    setPick(p); setPlaces([])
    const r = await apiJson<{ data: ServerList }>(`/api/plugins/arrstack/vpn/servers?provider=${encodeURIComponent(p.id)}`)
    if (r.ok && r.body?.data) setPlaces(r.body.data.rows.map(x => x.region))
  }

  const running = !!job && job.phase !== 'done'
  return (
    <div className={b.choose}>
      <div className={c.row} role="tablist" aria-label="Choose">
        <button type="button" role="tab" aria-selected={tab === 'servers'} className={tab === 'servers' ? c.primary : c.ghost} onClick={() => setTab('servers')}>Servers</button>
        <button type="button" role="tab" aria-selected={tab === 'providers'} className={tab === 'providers' ? c.primary : c.ghost} onClick={() => setTab('providers')}>Providers</button>
      </div>
      {err && <p className={c.bad} role="alert">{err}</p>}
      {job && (
        <div className={c.result} data-result={job.phase === 'done' ? (job.result?.ok ? 'queued' : 'removed-executable') : 'queued'} role="status">
          <p>{job.phase === 'done' ? job.result?.summary : `${PHASE_WORD[job.phase]} Switching to ${job.to}.`}</p>
          {job.result?.notes.map(n => <p key={n} className={c.note}>{n}</p>)}
        </div>
      )}
      {ask && <ConfirmBox text={ask.text} yes={ask.yes} busy={busy} onYes={() => void start()} onNo={() => setAsk(null)} />}
      {tab === 'servers' && list && (
        <ServersView list={list} canAct={canAct && !running && !ask} measuring={measuring} all={all} onAll={() => setAll(a => !a)} onMeasure={() => void measure()}
          onSwitch={region => setAsk({ text: switchConfirm(region, 'region', current), yes: `Switch to ${region}`, body: { region }, path: '/api/plugins/arrstack/vpn/switch' })} />
      )}
      {tab === 'providers' && provs && !pick && <ProvidersView data={provs} canAct={canAct && !running && !ask} onPick={p => void openPick(p)} />}
      {tab === 'providers' && pick && (
        <ProviderForm key={pick.id} p={pick} places={places} busy={busy || running} onCancel={() => setPick(null)}
          onSave={(protocol, values) => saveLogin(pick.id, protocol, values)}
          onSwitch={(protocol, place) => setAsk({ text: switchConfirm(pick.label + (place ? ` (${place})` : ''), 'provider', current), yes: `Switch to ${pick.label}`, body: { provider: pick.id, protocol, place: place || null }, path: '/api/plugins/arrstack/vpn/provider/switch' })} />
      )}
    </div>
  )
}
