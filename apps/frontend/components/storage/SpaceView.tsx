'use client'

// =============================================================================
//  HyperProx — Storage: where the space went (the Space tab and the strip above every tab)
//
//  One reading from /api/storage/space. The strip says what needs a look (a draining release, problem cards with their fix);
//  the tab shows the pools against Ceph's own limits, the recycle bins, the biggest folders and disks, and who is busy.
//  Every block says when it was read. The API holds every rule; this page only shows it and asks.
// =============================================================================

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { apiJson, atLeast } from '@/lib/api'
import { IN_PAGE } from '@/lib/confirm-bus'
import { useSession } from '@/lib/session'
import { Details, GlowBars, Panel, Pill, ProgressBar, Spark, Tiles, bytes, rate, styles } from '@/components/visual/kit'
import { BusyNote, Modal, Notice } from '@/components/vault/ui'
import { ageText, cleanText, etaText, levelTone, purgeLine, readTime, sectionDomId, type SourceRead } from '@/lib/space'

interface Bin {
  id: string; path: string; apps: Array<{ app: string; cleanupDays: number | null }>; status: string; bytes: number; files: number; oldest: number | null
  itemCount: number; items: Array<{ name: string; bytes: number; modified: number | null }>; canEmpty: boolean; why: string | null; listing: string; readAt: number
}
interface Purge { fs: string; pendingBytes: number; draining: boolean; etaSeconds: number | null; progress: number | null; stalled: boolean; opsRunning: number; queued: number }
interface Folder { path: string; name: string; bytes: number; files: number; share: number; children: Folder[] }
interface Problem { id: string; level: 'crit' | 'warn' | 'info'; title: string; detail: string; action: { kind: 'empty-bin'; binId: string } | { kind: 'open'; section: string } | null }
interface PoolRow {
  id: number; name: string; kind: string; size: number | null; stored: number; used: number; maxAvail: number; percentUsed: number; noReplicas: boolean
  deviceClass: string | null; fullest: { name: string; percent: number } | null; sentence: string | null; level: string
  trend: { perDay: number | null; perDayLow: number | null; perDayHigh: number | null; daysToFull: number | null; daysToFullSoon: number | null; daysToFullLate: number | null; days: number; spark: number[] } | null
}
export interface SpaceReport {
  readAt: number; ratios: { nearfull: number; backfillfull: number; full: number } | null; pools: PoolRow[]; purge: Purge[]; trash: Array<{ pool: string; name: string }>
  bins: Bin[]; binsOff: string[]; foldersError: string | null; folders: Array<{ mount: string; bytes: number; files: number; folders: Folder[]; error?: string }>
  images: Array<{ pool: string; name: string; provisioned: number; snapshots: number; guest: { vmid: number; name: string; type: string } | null }>
  activity: { pools: Array<{ name: string; readBps: number; writeBps: number; readIops: number; writeIops: number }>; guests: Array<{ id: string; vmid: number; name: string; readBps: number; writeBps: number }>
    recovery: { active: boolean; bytesPerSec: number; movingShare: number; etaSeconds: number | null; degraded: boolean } | null }
  problems: Problem[]; sources: { ceph: SourceRead; metrics: SourceRead; arr: SourceRead }
}

export function useSpace(enabled = true) {
  const [report, setReport] = useState<SpaceReport | null>(null)
  const [canEmpty, setCanEmpty] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const load = useCallback(async (refresh = false) => {
    if (refresh) setBusy(true)
    const r = await apiJson<{ data: SpaceReport; canEmpty: boolean }>(`/api/storage/space${refresh ? '?refresh=1' : ''}`)
    setBusy(false)
    if (r.ok && r.body?.data) { setReport(r.body.data); setCanEmpty(!!r.body.canEmpty); setError(null) }
    else if (r.code !== 'ceph_unavailable') setError(r.error ?? 'The space reading failed.')
  }, [])
  const draining = !!report?.purge.some(p => p.draining) || !!report?.activity.recovery?.active
  useEffect(() => {
    if (!enabled) return
    load(); const t = setInterval(() => { if (typeof document === 'undefined' || !document.hidden) load() }, draining ? 20_000 : 60_000)
    return () => clearInterval(t)
  }, [load, enabled, draining])
  return { report, canEmpty, error, busy, reload: load }
}

const ago = (ms: number) => ageText(ms)

// ── the empty-bin dialog ───────────────────────────────────────────────────────────────────────────────────────────

function EmptyBinDialog({ bin, onClose, onDone }: { bin: Bin; onClose: () => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'error' | 'info'; text: string } | null>(null)
  const go = async () => {
    setBusy(true); setMsg(null)
    const r = await apiJson<{ data: { deleted: number; freedBytes: number; remaining: number } }>('/api/storage/space/bins/empty', 'POST', { binId: bin.id, listing: bin.listing }, IN_PAGE)
    setBusy(false)
    if (r.ok && r.body?.data) {
      const d = r.body.data
      setMsg({ kind: 'info', text: `Emptied ${d.deleted} item${d.deleted === 1 ? '' : 's'}, ${bytes(d.freedBytes)}. CephFS gives the space back over the next minutes: the Space tab shows it draining.` }); onDone()
    } else setMsg({ kind: 'error', text: r.code === 'changed' ? 'The bin changed since you opened this. Close it and review what is in it now.' : (r.error ?? 'It could not be emptied.') })
  }
  const done = msg?.kind === 'info'
  return (
    <Modal title="Empty this recycle bin?" onClose={onClose} footer={<>
      <button className={styles.btn} onClick={onClose}>{done ? 'Close' : 'Cancel'}</button>
      {!done && <button className={`${styles.btn} ${styles.btnPri}`} disabled={busy} onClick={go}>{busy ? 'Emptying…' : `Delete ${bin.itemCount} item${bin.itemCount === 1 ? '' : 's'} for good`}</button>}
    </>}>
      <p style={{ marginTop: 0 }}>{bin.path} holds <strong>{bytes(bin.bytes)}</strong> in {bin.files.toLocaleString()} files, oldest {bin.oldest ? ago(bin.oldest) : 'unknown'}. Everything below is deleted for good. Nothing outside this folder is touched, and anything that lands in it after you opened this stays.</p>
      <ul style={{ listStyle: 'none', padding: 0, margin: '8px 0', display: 'grid', gap: 4, fontFamily: 'var(--font-mono)', fontSize: 12 }}>
        {bin.items.map(i => <li key={i.name} style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}><span style={{ overflowWrap: 'anywhere' }}>{i.name}</span><span style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{bytes(i.bytes)}</span></li>)}
        {bin.itemCount > bin.items.length && <li style={{ color: 'var(--text-muted)' }}>and {bin.itemCount - bin.items.length} smaller items</li>}
      </ul>
      {busy && <BusyNote>Emptying… a large bin can take a minute.</BusyNote>}
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
    </Modal>
  )
}

// ── the strip: always on top ───────────────────────────────────────────────────────────────────────────────────────

export function SpaceStrip({ report, canEmpty, onOpen, onEmpty }: { report: SpaceReport | null; canEmpty: boolean; onOpen: (section: string) => void; onEmpty: (binId: string) => void }) {
  if (!report) return null
  const draining = report.purge.filter(p => p.draining)
  const probs = report.problems
  if (!draining.length && !probs.length && !report.activity.recovery?.active) return null
  return (
    <div style={{ display: 'grid', gap: 8 }} aria-label="Space notices">
      {draining.map(p => (
        <div key={p.fs} className={styles.callout} role="status" style={{ borderStyle: 'solid' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
            <strong>Space is being freed</strong>
            <button className={styles.btn} onClick={() => onOpen('purge')}>Details</button>
          </div>
          <p style={{ margin: '0 0 8px' }}>{purgeLine(p, bytes)}</p>
          <ProgressBar value={p.progress} label="Space released so far" />
        </div>
      ))}
      {probs.map(p => (
        <div key={p.id} className={styles.callout} role={p.level === 'crit' ? 'alert' : 'status'}
          style={{ borderStyle: 'solid', borderColor: p.level === 'crit' ? 'var(--crit)' : p.level === 'warn' ? 'var(--warn)' : undefined }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <div style={{ minWidth: 0, flex: '1 1 220px' }}><strong>{p.title}</strong><div style={{ color: 'var(--text-soft)', fontSize: 13 }}>{p.detail}</div></div>
            {p.action?.kind === 'empty-bin' && (canEmpty
              ? <button className={`${styles.btn} ${styles.btnPri}`} onClick={() => onEmpty((p.action as any).binId)}>Review and empty</button>
              : <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>An admin can empty it</span>)}
            {p.action?.kind === 'open' && <button className={styles.btn} onClick={() => onOpen((p.action as any).section)}>{(p.action as any).section === 'folders' ? 'See what is using it' : 'Show me'}</button>}
          </div>
        </div>
      ))}
    </div>
  )
}

// ── the tab ────────────────────────────────────────────────────────────────────────────────────────────────────────

function SourceNote({ s, what, href, linkText }: { s: SourceRead; what: string; href?: string; linkText?: string }) {
  if (s.ok) return null
  return <Notice kind="warn">{what} could not be read: {s.error ?? 'no answer'}. {href && <Link href={href} style={{ textDecoration: 'underline' }}>{linkText}</Link>}</Notice>
}

const when = (s: SourceRead) => readTime(s.at)

export function SpaceTab({ report, canEmpty, error, busy, reload, onEmpty }: { report: SpaceReport | null; canEmpty: boolean; error: string | null; busy: boolean; reload: (refresh?: boolean) => void; onEmpty: (binId: string) => void }) {
  if (error && !report) return <Notice kind="error">{error}</Notice>
  if (!report) return <p className={styles.empty} role="status">Reading the space…</p>
  const r = report
  const rec = r.activity.recovery
  const busiest = Math.max(1, ...r.activity.guests.map(g => g.readBps + g.writeBps))
  return (
    <>
      <div className={styles.row} style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>{readTime(r.readAt)}</span>
        <button className={styles.btn} disabled={busy} onClick={() => reload(true)}>{busy ? 'Reading…' : 'Read again'}</button>
      </div>
      <SourceNote s={r.sources.ceph} what="Ceph's numbers" href="/settings" linkText="Check the node login in Settings." />
      <SourceNote s={r.sources.metrics} what="The history" href="/monitoring" linkText="Open Monitoring." />

      <Panel title="Space being freed" sub={`CephFS · ${when(r.sources.ceph)}`} id={sectionDomId('purge')}>
        {r.purge.length === 0 ? <p className={styles.empty}>No CephFS on this cluster, or it could not be read.</p> : r.purge.map(p => (
          <div key={p.fs} style={{ display: 'grid', gap: 8 }}>
            <p style={{ margin: 0 }}>{purgeLine(p, bytes)}</p>
            {p.draining && <ProgressBar value={p.progress} label="Space released so far" />}
            {p.draining && <p style={{ margin: 0, fontSize: 12, color: 'var(--text-muted)' }}>Deleted files are released later by CephFS, so the pool keeps its old size at first. {p.queued.toLocaleString()} items queued.</p>}
          </div>
        ))}
        {r.trash.length > 0 && <p style={{ margin: '10px 0 0' }}><Pill tone="warn">Ceph trash</Pill> {r.trash.length} deleted disk image{r.trash.length === 1 ? '' : 's'} still hold space: {r.trash.slice(0, 5).map(t => t.name).join(', ')}.</p>}
      </Panel>

      <Panel title="Recycle bins" sub={`Sonarr, Radarr, Lidarr · ${when(r.sources.arr)}`} id={sectionDomId('bins')}>
        <SourceNote s={r.sources.arr} what="The apps' recycle-bin settings" href="/plugins/arrstack" linkText="Open the Arr Stack plug-in." />
        {r.bins.length === 0 && r.sources.arr.ok && <p className={styles.empty}>No recycle bin is set{r.binsOff.length ? ` in ${r.binsOff.join(', ')}` : ''}: deleted files go straight to the bin of the operating system, or are removed.</p>}
        {r.bins.map(b => (
          <div key={b.id} style={{ display: 'grid', gap: 6, padding: '8px 0' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <div><strong style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}>{b.path}</strong>
                <div style={{ color: 'var(--text-soft)', fontSize: 13 }}>{b.apps.map(a => `${a.app} ${cleanText(a.cleanupDays)}`).join(' · ')}</div></div>
              {b.canEmpty && canEmpty && <button className={`${styles.btn} ${styles.btnPri}`} onClick={() => onEmpty(b.id)}>Empty now</button>}
            </div>
            {b.status === 'ok'
              ? <p style={{ margin: 0 }}><strong>{bytes(b.bytes)}</strong> · {b.files.toLocaleString()} files · {b.itemCount} top-level item{b.itemCount === 1 ? '' : 's'} · oldest {b.oldest ? ago(b.oldest) : 'none'} <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>({readTime(b.readAt)})</span></p>
              : <p style={{ margin: 0, color: 'var(--text-muted)' }}>{b.status === 'absent' ? 'The folder does not exist yet: nothing has been recycled.' : b.why ?? 'It could not be read.'}</p>}
            {b.status === 'ok' && b.why && <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 13 }}>{b.why}</p>}
            {b.canEmpty && !canEmpty && <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 13 }}>An admin can empty this bin.</p>}
          </div>
        ))}
      </Panel>

      <Panel title="Pools against Ceph's limits" sub={`${when(r.sources.ceph)}${r.ratios ? ` · warns at ${Math.round(r.ratios.nearfull * 100)}%, refuses writes at ${Math.round(r.ratios.full * 100)}%` : ''}`} id={sectionDomId('pools')}>
        {r.pools.length === 0 ? <p className={styles.empty}>No pools read.</p> : r.pools.map(p => (
          <div key={p.id} style={{ display: 'grid', gap: 6, padding: '8px 0' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <strong>{p.name}</strong><span style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}>{bytes(p.stored)} stored · {bytes(p.maxAvail)} left to write</span>
            </div>
            <GlowBars label={`${p.name} used`} max={100} hiAt={Math.round((r.ratios?.nearfull ?? 0.88) * 100)} items={[{ key: p.name, label: 'pool', value: Math.round(p.percentUsed), text: `${p.percentUsed}%` }]} />
            {p.sentence && <p style={{ margin: 0, fontSize: 13, color: levelTone(p.level) === 'good' ? 'var(--text-soft)' : `var(--${levelTone(p.level)})` }}>{p.sentence}</p>}
            {p.noReplicas && <p style={{ margin: 0, fontSize: 12 }}><Pill tone="accent">accepted</Pill> <span style={{ color: 'var(--text-muted)' }}>Ceph's "no replicas" warning is intentional here: the pool keeps one copy on purpose.</span></p>}
            {p.trend && (p.trend.perDay !== null
              ? <p style={{ margin: 0, fontSize: 13, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}><Spark data={p.trend.spark} />
                {p.trend.perDay > 0
                  ? `A typical day adds ${bytes(p.trend.perDay)} (middle half of the last ${Math.round(p.trend.days)} days: ${bytes(Math.max(0, p.trend.perDayLow ?? 0))} to ${bytes(p.trend.perDayHigh ?? 0)})${p.trend.daysToFull !== null ? `; full in ${p.trend.daysToFullSoon !== null && p.trend.daysToFullLate !== null ? `${etaText(p.trend.daysToFullSoon * 86400).replace('about ', '')} to ${etaText(p.trend.daysToFullLate * 86400).replace('about ', '')}` : etaText(p.trend.daysToFull * 86400)}` : ''}. One big import moves the range, not the typical day.`
                  : `Not growing on a typical day over the last ${Math.round(p.trend.days)} days.`}
                <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>{when(r.sources.metrics)}</span></p>
              : <p style={{ margin: 0, fontSize: 12, color: 'var(--text-muted)' }}>Not enough history yet to project when it fills.</p>)}
          </div>
        ))}
      </Panel>

      <Panel title="What is using it" sub={`CephFS folders by size · ${when(r.sources.ceph)}`} id={sectionDomId('folders')}>
        {r.foldersError || r.folders.every(f => f.error) ? <Notice kind="warn">{r.foldersError ?? 'No CephFS folder could be read on the node.'}</Notice> : r.folders.filter(f => !f.error).map(m => (
          <div key={m.mount}>
            <GlowBars label={`Folders in ${m.mount}`} max={100} items={m.folders.slice(0, 8).map(f => ({ key: f.path, label: f.name, value: Math.round(f.share * 100), text: `${bytes(f.bytes)} · ${Math.round(f.share * 100)}%`, title: `${f.path}: ${f.files.toLocaleString()} files` }))} />
            <Details summary="Inside the biggest folders" sub={`${m.mount} · ${bytes(m.bytes)} · ${m.files.toLocaleString()} files`}>
              {m.folders.filter(f => f.children.length).map(f => (
                <p key={f.path} style={{ margin: '4px 0', fontSize: 13 }}><strong>{f.name}</strong>: {f.children.map(c => `${c.name} ${bytes(c.bytes)}`).join(' · ')}</p>
              ))}
            </Details>
          </div>
        ))}
        {r.images.length > 0 && <Details summary="Largest disk images" sub="provisioned size, not what is written">
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 4, fontSize: 13 }}>
            {r.images.map(i => <li key={i.pool + i.name} style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><span>{i.guest ? `${i.guest.name} (${i.guest.type === 'qemu' ? 'VM' : 'CT'} ${i.guest.vmid})` : i.name} <span style={{ color: 'var(--text-muted)' }}>{i.name}</span>{i.snapshots > 0 && <span style={{ color: 'var(--text-muted)' }}> · +{i.snapshots} snapshot{i.snapshots === 1 ? '' : 's'}</span>}</span><span>{bytes(i.provisioned)}</span></li>)}
          </ul></Details>}
      </Panel>

      <Panel title="Activity now" sub={`per pool and per guest · ${when(r.sources.metrics)}`} id={sectionDomId('activity')}>
        {rec?.active && <div style={{ marginBottom: 10 }}>
          <p style={{ margin: '0 0 6px' }}><Pill tone={rec.degraded ? 'warn' : 'accent'}>{rec.degraded ? 'repairing' : 'rebalancing'}</Pill> {Math.round(rec.movingShare * 1000) / 10}% of the data is still moving at {rate(rec.bytesPerSec)}{rec.etaSeconds !== null ? `, ${etaText(rec.etaSeconds)} left` : ''}. This is Ceph keeping the data spread evenly; it is not a fault.</p>
          <ProgressBar value={Math.max(0, Math.min(100, Math.round((1 - rec.movingShare) * 100)))} label="Data in its place" /></div>}
        <Tiles label="Client traffic per pool" items={r.activity.pools.map(p => ({ label: p.name, value: `${rate(p.readBps)} in · ${rate(p.writeBps)} out`, title: `${p.readIops + p.writeIops} operations a second` }))} />
        {r.activity.guests.length > 0
          ? <><h4 style={{ margin: '12px 0 6px', fontSize: 13 }}>Busiest guests (disk, last 5 minutes)</h4>
            <GlowBars label="Busiest guests" max={100} items={r.activity.guests.map(g => ({ key: g.id, label: `${g.name} (${g.id.startsWith('qemu') ? 'VM' : 'CT'} ${g.vmid})`, value: Math.round(((g.readBps + g.writeBps) / busiest) * 100), text: `${rate(g.readBps)} read · ${rate(g.writeBps)} written` }))} /></>
          : <p style={{ margin: '8px 0 0', color: 'var(--text-muted)' }}>{r.sources.metrics.ok ? 'No guest is doing much disk I/O.' : 'Guest activity needs Monitoring.'}</p>}
      </Panel>
    </>
  )
}

/** Wraps the empty dialog for whichever page holds the report. */
export function useEmptyBin(report: SpaceReport | null, reload: (refresh?: boolean) => void) {
  const [binId, setBinId] = useState<string | null>(null)
  const bin = report?.bins.find(b => b.id === binId) ?? null
  const dialog = bin ? <EmptyBinDialog bin={bin} onClose={() => { setBinId(null); reload(true) }} onDone={() => reload(true)} /> : null
  return { open: setBinId, dialog }
}

export function useCanAct() { const { role } = useSession(); return atLeast(role, 'admin') }
