'use client'

// =============================================================================
//  HyperProx — the Ollama plug-in page
//
//  A model shelf (a tile per installed model; a glowing ring marks the ones loaded in memory, with the GPU and CPU split
//  and when each unloads), a speed gauge per model from a one-click short test, a health header (version, update, disk,
//  the machine's memory and GPU), who uses this Ollama, models that fit your hardware to pull from, and a card for
//  each problem with its fix. Every action is confirmed first (the server enforces it and says in words what it will
//  do), audited, and read back. Admin only.
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { apiJson, atLeast } from '@/lib/api'
import { useSession } from '@/lib/session'
import { BusyNote, Notice } from '@/components/vault/ui'
import { HudHeader, Icon, Panel, Pill, ProgressBar, SemiGauge, styles as vs } from '@/components/visual/kit'
import { NotSetUp, PluginSwitcher, ReadBar, useSetupState } from '@/components/plugins/visual/plugin-kit'
import { AppUpdateButton } from '@/components/updates/AppUpdateDialog'
import { MODEL_NAME, anyPulling, expiry, fitTone, gaugeMax, modelFacts, placement, plural, shelfOrder, shownRecommendations, size, type Consumer, type Model, type Overview, type PullView, type Problem, type Recommendation } from './logic'
import { PluginUpdatesLine } from '@/components/updates/PluginUpdates'
import { GuestPicker } from '@/components/plugins/GuestPicker'

const API = '/api/plugins/ollama'
const dim = { color: 'var(--text-dim)' } as const

export function ProblemList({ problems, busy, onFix, onChanged }: { problems: Problem[]; busy: string | null; onFix: (p: Problem) => void; onChanged?: () => void }) {
  if (!problems.length) return <p className="text-sm" style={{ color: 'var(--good)' }}><Icon name="check" size={14} /> No problems: Ollama answers and nothing needs attention.</p>
  return (
    <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
      {problems.map(p => (
        <li key={p.id} data-sev={p.severity} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <Icon name={p.severity === 'bad' ? 'error' : 'warn'} size={18} label={p.severity === 'bad' ? 'Problem' : 'Warning'} />
          <div style={{ flex: 1, minWidth: 200 }}><b>{p.title}</b><p style={{ margin: '2px 0 0', fontSize: 13, ...dim }}>{p.detail}</p></div>
          {p.fix && <button type="button" className={`${vs.btn} ${p.severity === 'bad' ? vs.btnPri : ''}`} disabled={busy === p.id} onClick={() => onFix(p)}>{busy === p.id ? 'Working…' : p.fix.label}</button>}
          {!p.fix && p.app && <AppUpdateButton app={{ vmid: p.app.vmid, provider: p.app.provider }} label={p.app.label} kind="primary" onChanged={onChanged} />}
          {!p.fix && p.help && <Link href={p.help.href} className={vs.btn} style={{ textDecoration: 'none' }}>{p.help.label}</Link>}
          {p.pick && <div style={{ flexBasis: '100%', paddingLeft: 28 }}><GuestPicker plugin="ollama" question={p.pick.label} onChanged={onChanged} /></div>}
        </li>
      ))}
    </ul>
  )
}

export function ModelTile({ m, now, busy, onAct }: { m: Model; now: number; busy: string | null; onAct: (action: 'benchmark' | 'unload' | 'delete', m: Model) => void }) {
  const pl = placement(m.loaded)
  const glow = m.loaded ? (pl.tone === 'good' ? 'var(--good)' : 'var(--warn)') : null
  return (
    <li data-loaded={m.loaded ? 'true' : 'false'} aria-label={`${m.name}, ${size(m.sizeBytes)}, ${pl.text}`} style={{
      listStyle: 'none', padding: 12, borderRadius: 14, background: 'var(--ground-inset)', display: 'flex', flexDirection: 'column', gap: 8,
      border: glow ? `2px solid ${glow}` : '1px solid var(--line, rgba(127,127,127,.25))',
      boxShadow: glow ? `0 0 18px -4px color-mix(in srgb, ${glow} var(--glow, 60%), transparent), inset 0 0 12px -6px ${glow}` : undefined,
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'baseline' }}>
        <b style={{ overflowWrap: 'anywhere' }}>{m.name}</b><span style={dim}>{size(m.sizeBytes)}</span>
      </div>
      <span style={{ fontSize: 12.5, ...dim }}>{modelFacts(m)}</span>
      {m.loaded ? (
        <div>
          <div role="img" aria-label={`${m.loaded.gpuPercent}% of the model is on the GPU`} style={{ display: 'flex', height: 8, borderRadius: 4, overflow: 'hidden', background: 'var(--track, rgba(127,127,127,.2))' }}>
            <div style={{ width: `${m.loaded.gpuPercent}%`, background: 'var(--good)' }} />
            <div style={{ width: `${100 - m.loaded.gpuPercent}%`, background: 'var(--warn)' }} />
          </div>
          <span style={{ fontSize: 12.5, color: pl.tone === 'good' ? 'var(--good)' : 'var(--warn-2, var(--warn))' }}>Loaded · {pl.text} · {expiry(m.loaded.expiresAt, now)}</span>
        </div>
      ) : <span style={{ fontSize: 12.5, ...dim }}>Not loaded</span>}
      {m.bench
        ? <SemiGauge value={m.bench.tokensPerSecond} max={gaugeMax(m.bench.tokensPerSecond)} label={`last test ${m.bench.at.slice(0, 10)}`} unit="tok/s" />
        : <span style={{ fontSize: 12.5, ...dim }}>No speed test yet.</span>}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button type="button" className={vs.btn} disabled={!!busy} onClick={() => onAct('benchmark', m)}>{busy === `benchmark:${m.name}` ? 'Testing…' : 'Speed test'}</button>
        {m.loaded && <button type="button" className={vs.btn} disabled={!!busy} onClick={() => onAct('unload', m)}>Unload</button>}
        <button type="button" className={vs.btn} disabled={!!busy} onClick={() => onAct('delete', m)}>Delete</button>
      </div>
    </li>
  )
}

export function Shelf({ models, now, busy, onAct }: { models: Model[]; now: number; busy: string | null; onAct: (a: 'benchmark' | 'unload' | 'delete', m: Model) => void }) {
  if (!models.length) return <p className="text-sm" style={dim}>No models yet. Pull one from the list below.</p>
  return <ul aria-label="Installed models" style={{ margin: 0, padding: 0, display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))' }}>{shelfOrder(models).map(m => <ModelTile key={m.name} m={m} now={now} busy={busy} onAct={onAct} />)}</ul>
}

export function Pulls({ pulls, onCancel }: { pulls: PullView[]; onCancel: (p: PullView) => void }) {
  if (!pulls.length) return null
  return (
    <ul aria-label="Pulls" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
      {pulls.map(p => (
        <li key={p.model}>
          <span style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 14 }}>
            <b style={{ overflowWrap: 'anywhere' }}>{p.model}</b>
            <span style={dim}>{p.state === 'running' ? `${p.percent ?? 0}% · ${size(p.completedBytes)} of ${size(p.totalBytes)}` : p.state === 'done' ? 'done' : 'failed'}</span>
          </span>
          {p.state === 'running' && <><ProgressBar value={p.percent} label={`Pulling ${p.model}`} /><span style={{ fontSize: 12.5, ...dim }}>{p.status} <button type="button" className={vs.btn} onClick={() => onCancel(p)}>Stop</button></span></>}
          {p.state === 'failed' && <span style={{ fontSize: 12.5, color: 'var(--crit-soft)' }}>{p.error}</span>}
          {p.state === 'done' && <ProgressBar value={100} variant="seed" label={`${p.model} pulled`} />}
        </li>
      ))}
    </ul>
  )
}

export function Recommendations({ list, host, busy, onPull }: { list: Recommendation[]; host: Overview['host']; busy: string | null; onPull: (id: string) => void }) {
  return (
    <>
      <p className="text-sm" style={{ margin: '0 0 8px', ...dim }}>
        {host?.ramBytes ? `Weighed against ${host.name ?? 'the machine Ollama runs on'}: ${size(host.ramBytes)} of memory${host.gpu ? ` and a shared GPU${host.vramBytes ? ` with ${size(host.vramBytes)}` : ''}` : ', no GPU'}.` : 'HyperProx could not tell how much memory the machine has, so only the download sizes are shown.'}
      </p>
      <ul aria-label="Models that fit" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
        {shownRecommendations(list).map(r => (
          <li key={r.id} style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 180 }}><b>{r.name}</b> <span style={dim}>{r.id} · {r.sizeGb} GB</span><p style={{ margin: 0, fontSize: 12.5, ...dim }}>{r.note}</p></div>
            <Pill tone={fitTone(r.fit)}>{r.fitWords}</Pill>
            {r.installed ? <Pill tone="good">installed</Pill>
              : <button type="button" className={vs.btn} disabled={r.pulling || busy === `pull:${r.id}` || r.fit === 'no'} onClick={() => onPull(r.id)}>{r.pulling ? 'Pulling…' : 'Pull'}</button>}
          </li>
        ))}
      </ul>
    </>
  )
}

export function Consumers({ list }: { list: Consumer[] }) {
  if (!list.length) return <p className="text-sm" style={dim}>HyperProx does not know of anything using this Ollama yet.</p>
  return (
    <ul aria-label="Who is using it" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
      {list.map(c => (
        <li key={c.id} style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 180 }}><b>{c.name}</b><p style={{ margin: 0, fontSize: 12.5, ...dim }}>{c.detail}{c.model ? ` · model ${c.model}` : ''}</p></div>
          {!c.connected ? <Pill tone="warn">not connected</Pill>
            : c.usesThis === false ? <Pill tone="warn">uses a different Ollama</Pill>
            : <Pill tone="good">{c.loadedNow ? 'using it now' : 'connected'}</Pill>}
          <span style={{ fontSize: 12.5, ...dim }}>{c.lastUsed ? `last used ${c.lastUsed.slice(0, 16).replace('T', ' ')}` : 'last use not recorded'}</span>
        </li>
      ))}
    </ul>
  )
}

export function OllamaPage() {
  const { role } = useSession()
  const admin = atLeast(role, 'admin')
  const [o, setO] = useState<Overview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null)
  const [typed, setTyped] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const [readAt, setReadAt] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)
  const setup = useSetupState('ollama')
  // "Expires in" counts down from the clock, not from the last read, so it keeps moving between reads.
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t) }, [])

  const load = useCallback(async () => {
    setLoading(true)
    const r = await apiJson<{ data: Overview }>(`${API}/overview`)
    setLoading(false)
    if (r.ok) { setO(r.body!.data); setError(null); setNow(Date.now()); setReadAt(Date.now()) } else setError(r.error ?? 'Could not read Ollama.')
  }, [])
  useEffect(() => { if (admin) void load() }, [admin, load])
  const pulling = anyPulling(o)
  const timer = useRef<ReturnType<typeof setInterval> | null>(null)
  useEffect(() => {
    if (!pulling) return
    timer.current = setInterval(() => void load(), 2000)
    return () => { if (timer.current) clearInterval(timer.current) }
  }, [pulling, load])

  if (!admin) return (
    <div className={vs.page}><PluginSwitcher current="ollama" />
      <Notice kind="info">The Ollama plug-in page needs the admin role. The card on the Plug-ins page shows the totals.</Notice></div>
  )

  const act = async (key: string, body: Record<string, unknown>) => {
    setBusy(key); setNote(null)
    const r = await apiJson<{ data: { message: string } }>(`${API}/actions`, 'POST', body)
    setBusy(null)
    setNote(r.ok ? { text: r.body!.data.message, ok: true } : { text: r.error ?? 'Nothing was changed.', ok: false })
    await load()
  }
  const fix = (p: Problem) => p.fix && act(p.id, p.fix.action === 'pull' ? { action: 'pull', model: p.fix.model } : { action: p.fix.action })
  const pull = (id: string) => act(`pull:${id}`, { action: 'pull', model: id })
  const tile = (a: 'benchmark' | 'unload' | 'delete', m: Model) => act(`${a}:${m.name}`, { action: a, model: m.name })
  const typedOk = MODEL_NAME.test(typed.trim())

  const chips = o ? [
    { label: 'models', value: o.models.length, tone: 'accent' as const },
    { label: 'loaded', value: o.loadedCount, tone: o.loadedCount ? 'good' as const : 'dim' as const },
    { label: 'disk', value: size(o.diskBytes), tone: 'accent' as const },
    { label: 'ollama', value: o.answering ? 'up' : 'down', tone: o.answering ? 'good' as const : 'crit' as const },
  ] : [{ label: 'reading', value: '…', tone: 'dim' as const }]

  return (
    <div className={vs.page}>
      <PluginSwitcher current="ollama" />
      <HudHeader eyebrow="Plug-in · AI" title="Ollama" icon="cloud" chips={chips} actions={<ReadBar readAt={readAt} loading={loading} onRefresh={() => void load()} />} />
      {setup.configured === false && !o
        ? <NotSetUp id="ollama" name="Ollama" needs={setup.needs} hasSettings={setup.hasSettings} installHref="/catalogue?recipe=ollama" installLabel="Install Ollama from the Catalogue" />
        : error && <Notice kind="error">{error}{' '}<button type="button" onClick={() => void load()} disabled={loading} style={{ color: 'var(--hx-accent)', textDecoration: 'underline' }}>Check again</button>{' · '}<Link href="/ai" style={{ color: 'var(--hx-accent)' }}>Connect an Ollama on the AI page</Link></Notice>}
      {!o && !error && setup.configured !== false && <BusyNote>Reading Ollama…</BusyNote>}
      {note && <p className="text-sm" role="status" style={{ color: note.ok ? 'var(--good)' : 'var(--warn-2)' }}>{note.text}</p>}
      {o && (
        <>
          <Panel title="Health" sub={o.version ? `Ollama ${o.version}` : undefined}>
            <p className="text-sm" role="status" style={{ margin: 0 }}>
              {o.answering ? <><Pill tone="good">answering</Pill> {plural(o.models.length, 'model')} using {size(o.diskBytes)} of disk.</> : <><Pill tone="bad">not answering</Pill> {o.error}</>}
              {o.updateAvailable && <> <Pill tone="warn">{`${o.latestVersion} is available`}</Pill></>}
              {o.updateAvailable === false && <> <Pill tone="good">up to date</Pill></>}
            </p>
            {o.guest && <div style={{ marginTop: 6 }}><GuestPicker plugin="ollama" question="Which container runs Ollama?" onChanged={() => void load()} folded /></div>}
            {o.host && <p className="text-sm" style={{ margin: '6px 0 0', ...dim }}>Runs in {o.host.name ?? 'a container'}: {o.host.ramBytes ? `${size(o.host.ramBytes)} memory` : 'memory unknown'}, {o.host.gpu ? `${o.host.gpu.vendor} GPU shared` : 'no GPU shared'}.</p>}
          </Panel>
          <Panel title="What needs you"><ProblemList problems={o.problems} busy={busy} onFix={p => void fix(p)} onChanged={() => void load()} /><PluginUpdatesLine plugin="ollama" /></Panel>
          <Panel title="Model shelf" sub={`${plural(o.models.length, 'model')} · ${o.loadedCount} loaded`}><Shelf models={o.models} now={now} busy={busy} onAct={(a, m) => void tile(a, m)} /></Panel>
          {o.pulls.length > 0 && <Panel title="Pulls"><Pulls pulls={o.pulls} onCancel={p => void act(`cancel:${p.model}`, { action: 'cancel-pull', model: p.model })} /></Panel>}
          <Panel title="Pull a model" sub="Names like llama3.2:3b">
            <form onSubmit={e => { e.preventDefault(); if (typedOk) { void pull(typed.trim()); setTyped('') } }} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
              <input aria-label="Model name" value={typed} onChange={e => setTyped(e.target.value)} placeholder="llama3.2:3b" style={{ flex: 1, minWidth: 180 }} />
              <button type="submit" className={`${vs.btn} ${vs.btnPri}`} disabled={!typedOk || !!busy}>Pull</button>
            </form>
            <Recommendations list={o.recommendations} host={o.host} busy={busy} onPull={id => void pull(id)} />
          </Panel>
          <Panel title="Who's using it"><Consumers list={o.consumers} /></Panel>
        </>
      )}
    </div>
  )
}
