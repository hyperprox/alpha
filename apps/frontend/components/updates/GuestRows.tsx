'use client'

// One row per guest. Open it for its packages, apps and compose projects, and "Update just this".

import { useState } from 'react'
import type { UpdatesGuest, UpdatesTarget } from '@hyperprox/types'
import { isNoLoginText } from '@/lib/node-login'
import { skipReason } from '@/lib/skip-reasons'
import { guestChips, guestOrder, guestSelection, guestsByNode, guestSummary, pkgSummary } from '@/lib/updates-overview'
import { Badge, Btn, Chevron } from './ui'
import { PkgSummary } from './PkgList'
import { AppUpdateButton } from './AppUpdateDialog'
import { rollbackLabel } from '@/lib/app-update'

function GuestRow({ g, targets, disabled, onUpdate, onAppUpdated }: { g: UpdatesGuest; targets: UpdatesTarget[] | null; disabled: boolean; onUpdate: (ids: string[]) => void; onAppUpdated?: () => void }) {
  const [all, setAll] = useState(false)
  const { head, more } = pkgSummary(g.pending)
  const sel = targets ? guestSelection(targets, g.vmid) : { ids: [], blocked: 'Still reading what can be updated.' }
  const images = (g.dockerImages ?? []).filter(i => i.latest !== null && i.latest !== i.current)
  const apps = (g.apps ?? []).filter(a => a.latest !== null && a.latest !== a.installed)
  const rollbacks = (g.apps ?? []).filter(a => a.previous && a.mode !== 'off' && !(a.latest !== null && a.latest !== a.installed))
  const compose = g.compose ?? []
  return (
    <details className="group rounded-md border open:md:col-span-2" style={{ borderColor: 'var(--border-dim)' }}>
      <summary className="flex min-h-[44px] cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 px-2 py-1 md:min-h-[32px] [&::-webkit-details-marker]:hidden">
        <span className="group-open:rotate-90" aria-hidden style={{ transition: 'transform 120ms' }}><Chevron open={false} /></span>
        <span className="min-w-0 basis-[calc(100%-1.75rem)] break-words text-sm sm:flex-1 sm:basis-0 sm:truncate" title={g.name}>
          <span className="font-semibold" style={{ color: 'var(--text-bright)' }}>{g.name}</span>{' '}
          <span className="font-mono text-xs" style={{ color: 'var(--text-muted)' }}>{g.type === 'lxc' ? 'ct' : 'vm'} {g.vmid}</span>
        </span>
        <span className="font-mono text-xs" style={{ color: g.snapshotCapable ? 'var(--good)' : 'var(--text-dim)' }}
              title={g.snapshotCapable ? 'A snapshot is taken first' : 'No snapshot possible here: bind mounts or storage block it'}>
          {g.snapshotCapable ? 'snapshot first' : 'no snapshot'}
        </span>
        {g.haManaged && <Badge tone="muted" title="Managed by HA">HA</Badge>}
        <span className="flex flex-wrap gap-1">
          {guestChips(g).map(c => <Badge key={c.label} tone={c.tone} title={c.title}>{c.label}</Badge>)}
        </span>
      </summary>
      <div className="space-y-2 px-3 pb-3 pl-7 text-sm" style={{ color: 'var(--text-soft)' }}>
        {g.error && <p className="text-xs" style={{ color: 'var(--crit-soft)', overflowWrap: 'anywhere' }}>{isNoLoginText(g.error) ? 'No saved node login' : g.error}</p>}
        {!g.snapshotCapable && <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Bind mounts or storage block snapshots, so this guest is updated without one; the run records that.</p>}
        <PkgSummary pkgs={g.pending} head={head} more={more} open={all} onToggle={() => setAll(a => !a)} />
        {compose.length > 0 && (
          <ul className="space-y-0.5 font-mono text-xs" aria-label="Compose projects">
            {compose.map(p => (
              <li key={p.dir} className="truncate" title={p.dir}>
                <span style={{ color: 'var(--text-bright)' }}>{p.name ?? p.dir}</span>{' '}
                <span style={{ color: 'var(--text-dim)' }}>{p.images.filter(i => i.latest !== null && i.latest !== i.current).length} of {p.images.length} images newer</span>
              </li>
            ))}
          </ul>
        )}
        {!compose.length && images.length > 0 && (
          <ul className="space-y-0.5 font-mono text-xs" aria-label="Docker images">
            {images.map(i => <li key={i.image} className="truncate"><span style={{ color: 'var(--text-bright)' }}>{i.image}</span> <span style={{ color: 'var(--warn)' }}>newer image waiting</span></li>)}
          </ul>
        )}
        {apps.length > 0 && (
          <ul className="space-y-0.5 font-mono text-xs" aria-label="Apps">
            {apps.map(a => (
              <li key={a.key} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="min-w-0 truncate"><span style={{ color: 'var(--text-bright)' }}>{a.name}</span> <span style={{ color: 'var(--text-dim)' }}>{a.installed} → </span><span style={{ color: 'var(--accent)' }}>{a.latest}</span></span>
                {a.mode !== 'off' && (
                  <AppUpdateButton app={{ vmid: g.vmid, provider: a.provider, appKey: a.key }} small disabled={disabled} label="Update just this app" ariaLabel={`Update ${a.name} in ${g.name} to ${a.latest}`} onChanged={onAppUpdated} />
                )}
              </li>
            ))}
          </ul>
        )}
        {rollbacks.length > 0 && (
          <ul className="space-y-0.5 font-mono text-xs" aria-label="Earlier versions kept">
            {rollbacks.map(a => (
              <li key={a.key} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="min-w-0 truncate"><span style={{ color: 'var(--text-bright)' }}>{a.name}</span> <span style={{ color: 'var(--text-dim)' }}>{a.installed}, {a.previous!.version} is kept</span></span>
                <AppUpdateButton app={{ vmid: g.vmid, provider: a.provider, appKey: a.key }} small disabled={disabled} label={rollbackLabel(a.name, a.previous!.version)} ariaLabel={`Roll ${a.name} in ${g.name} back to ${a.previous!.version}`} onChanged={onAppUpdated} />
              </li>
            ))}
          </ul>
        )}
        <div className="pt-1">
          <span title={sel.blocked}>
            <Btn small kind="ghost" disabled={disabled || !sel.ids.length} onClick={() => onUpdate(sel.ids)} aria-label={`Update just ${g.name}`}>Update just this</Btn>
          </span>
        </div>
      </div>
    </details>
  )
}

export function GuestRows({ guests, targets, disabled, onUpdate, onAppUpdated, onEditPolicy, onStoppedChoice }: {
  guests: UpdatesGuest[]; targets: UpdatesTarget[] | null; disabled: boolean; onUpdate: (ids: string[]) => void; onAppUpdated?: () => void
  /** Open the Policy editor at this guest. */
  onEditPolicy?: (vmid: number) => void
  /** Turn "update while stopped" on or off for a stopped guest. */
  onStoppedChoice?: (vmid: number, on: boolean) => void
}) {
  const managed = guests.filter(g => g.managed).sort(guestOrder)
  const skipped = guests.filter(g => !g.managed).sort((a, b) => a.node.localeCompare(b.node) || a.vmid - b.vmid)
  // Why they are skipped, counted by reason, so the closed list already says something.
  const reasons = new Map<string, number>()
  for (const g of skipped) { const t = skipReason(g).text.split(/[:,(]/)[0].trim(); reasons.set(t, (reasons.get(t) ?? 0) + 1) }
  const top = [...reasons.entries()].sort((a, b) => b[1] - a[1])
  const skippedWhy = top.slice(0, 2).map(([t, n]) => `${n} ${t.charAt(0).toLowerCase()}${t.slice(1)}`).join(', ') + (top.length > 2 ? ', and more' : '')
  return (
    <div>
      <p className="mb-2 font-mono text-xs" style={{ color: 'var(--text-muted)' }}>{guestSummary(managed)}</p>
      {guestsByNode(managed).map(grp => (
        <section key={grp.node} aria-label={`Guests on ${grp.node}`} className="mb-3">
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>{grp.node} <span className="font-mono">{grp.guests.length}</span></h3>
          <div className="grid gap-1 md:grid-cols-2">
            {grp.guests.map(g => <GuestRow key={g.vmid} g={g} targets={targets} disabled={disabled} onUpdate={onUpdate} onAppUpdated={onAppUpdated} />)}
          </div>
        </section>
      ))}
      {skipped.length > 0 && (
        <details className="border-t pt-1" style={{ borderColor: 'var(--hx-line)' }}>
          <summary className="min-h-[44px] cursor-pointer py-2 text-sm font-semibold" style={{ color: 'var(--text-muted)' }}>Skipped ({skipped.length}){skippedWhy ? <span className="ml-2 font-normal">{skippedWhy}</span> : null}</summary>
          <ul className="space-y-2 pb-2">
            {skipped.map(g => {
              const r = skipReason(g)
              const fix = r.fix
              return (
                <li key={g.vmid} className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                  <span><b style={{ color: 'var(--text-bright)' }}>{g.name}</b> <span className="font-mono text-xs" style={{ color: 'var(--text-muted)' }}>{g.type === 'lxc' ? 'ct' : 'vm'} {g.vmid}</span></span>
                  <span className="flex flex-wrap items-center gap-x-2 text-xs" style={{ color: 'var(--text-muted)' }}>
                    <span>{r.text}{r.note ? ` (${r.note})` : ''}</span>
                    {fix?.kind === 'policy' && onEditPolicy && (
                      <button type="button" className="underline" style={{ color: 'var(--accent)' }} onClick={() => onEditPolicy(g.vmid)} aria-label={`${fix.label} the policy for ${g.name}`}>{fix.label}</button>
                    )}
                    {fix?.kind === 'stopped-choice' && onStoppedChoice && (
                      <button type="button" className="underline" style={{ color: 'var(--accent)' }} disabled={disabled} onClick={() => onStoppedChoice(g.vmid, fix.kind === 'stopped-choice' && fix.on)}
                              aria-label={`${fix.on ? 'Update' : 'Stop updating'} ${g.name} while stopped`}>
                        {fix.on ? 'Update while stopped?' : 'Turn off'}
                      </button>
                    )}
                    {r.hint && <span>{r.hint}</span>}
                    {fix?.kind === 'stopped-choice' && onEditPolicy && (
                      <button type="button" className="underline" style={{ color: 'var(--accent)' }} onClick={() => onEditPolicy(g.vmid)}>Policy</button>
                    )}
                  </span>
                </li>
              )
            })}
          </ul>
        </details>
      )}
    </div>
  )
}
