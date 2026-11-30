'use client'

// =============================================================================
//  The TurnKey appliance panel: one page for every TurnKey appliance that has no plug-in of its own.
//  Shows its version, its services (running or failed, with a restart button), its web links, TKLBAM backup, waiting
//  security updates and where its first-boot login is kept in the vault. Every problem has a fix button. An appliance is
//  a container tagged "turnkey" (HyperProx adds the tag when it makes one from a TurnKey template).
// =============================================================================

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { apiJson, failureText } from '@/lib/api'
import { Page, HudHeader, Panel, Pill, styles } from '@/components/visual/kit'

interface Appliance { vmid: number; node: string; name: string; running: boolean; vaultItem: string }
type Fix = { kind: 'restart'; unit: string } | { kind: 'security-updates' } | { kind: 'link'; label: string; url: string }
interface Problem { id: string; text: string; fix?: Fix }
interface Reading {
  version: string; ip: string; services: Array<{ unit: string; state: string; ok: boolean }>; failed: string[]
  links: Array<{ label: string; url: string }>; tklbam: { state: 'none' | 'not-set-up' | 'ok'; detail: string }; securityPending: number
}

export default function TurnkeyPage() {
  const [list, setList] = useState<Appliance[] | null>(null)
  const [err, setErr] = useState('')
  const [pick, setPick] = useState<number | null>(null)
  const [data, setData] = useState<{ appliance: Appliance; reading: Reading | null; problems: Problem[]; note?: string } | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState('')

  useEffect(() => { (async () => {
    const r = await apiJson('/api/templates/turnkey')
    if (!r.ok) { setErr(failureText(r.body?.error ?? 'The appliances could not be read.')); return }
    setList(r.body.data.appliances); setPick(p => p ?? r.body.data.appliances[0]?.vmid ?? null)
  })() }, [])

  const read = useCallback(async (vmid: number) => {
    setData(null)
    const r = await apiJson(`/api/templates/turnkey/${vmid}`)
    if (!r.ok) { setErr(failureText(r.body?.error ?? 'That appliance could not be read.')); return }
    setErr(''); setData(r.body.data)
  }, [])
  useEffect(() => { if (pick !== null) void read(pick) }, [pick, read])

  const fix = async (p: Problem) => {
    if (!p.fix || pick === null) return
    if (p.fix.kind === 'link') { window.open(p.fix.url, '_blank', 'noopener,noreferrer'); return }
    setBusy(p.id); setMsg('')
    const r = p.fix.kind === 'restart'
      ? await apiJson(`/api/templates/turnkey/${pick}/restart`, 'POST', { unit: p.fix.unit })
      : await apiJson(`/api/templates/turnkey/${pick}/security-updates`, 'POST', {})
    setBusy('')
    if (r.ok) { setMsg(r.body.data.detail); void read(pick) }
    else if (r.code !== 'confirm_cancelled') setMsg(failureText(r.body?.error ?? 'The fix did not work.'))
  }

  const rd = data?.reading
  return (
    <Page>
      <HudHeader level={2} eyebrow="Plug-in" title="TurnKey appliances" icon="plugin" label="TurnKey appliance panel"
        chips={list ? [{ label: 'Appliances', value: list.length }, ...(data?.problems.length ? [{ label: 'Problems', value: data.problems.length, tone: 'warn' as const }] : [])] : []}>
        <p style={{ margin: 0, maxWidth: 680, fontSize: 15, lineHeight: 1.6, color: 'var(--text-soft)' }}>
          For every TurnKey appliance without a plug-in of its own. It reads the appliance from inside, and each problem it finds has a button to fix it.
          Appliances are containers tagged <code>turnkey</code>; HyperProx adds the tag when it installs one from the Catalogue.
        </p>
      </HudHeader>
      {err && <p role="alert" className={styles.callout} style={{ color: 'var(--crit)' }}>{err}</p>}
      {list && list.length === 0 && <p className={styles.empty}>No TurnKey appliance yet. <Link href="/catalogue#turnkey" style={{ color: 'var(--accent)' }}>Install one from the Catalogue</Link>, or tag an existing container <code>turnkey</code> in Proxmox.</p>}
      {list && list.length > 0 && (
        <div className={styles.row} role="group" aria-label="Appliances" style={{ gap: 8, flexWrap: 'wrap' }}>
          {list.map(a => <button key={a.vmid} type="button" aria-pressed={pick === a.vmid} className={`${styles.btn} ${pick === a.vmid ? styles.btnPri : ''}`} onClick={() => setPick(a.vmid)}>CT {a.vmid} · {a.name}{a.running ? '' : ' (stopped)'}</button>)}
        </div>
      )}
      {msg && <p role="status" className={styles.callout}>{msg}</p>}
      {pick !== null && !data && !err && <p className={styles.empty} role="status">Reading the appliance…</p>}
      {data && !rd && <p className={styles.empty}>{data.note ?? 'It could not be read.'}</p>}
      {data && rd && (<>
        <Panel title={data.appliance.name} sub={`CT ${data.appliance.vmid} on ${data.appliance.node}${rd.ip ? ` · ${rd.ip}` : ''}`}
          actions={<Pill tone={data.problems.length ? 'warn' : 'good'}>{data.problems.length ? `${data.problems.length} to fix` : 'healthy'}</Pill>}>
          <p style={{ margin: 0, fontSize: 14, color: 'var(--text-soft)' }}>{rd.version || 'Version not reported.'}</p>
          <div className={styles.row} style={{ gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
            {rd.links.map(l => <a key={l.label} className={styles.btn} href={l.url} target="_blank" rel="noreferrer noopener" style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', minHeight: 44 }}>{l.label} ↗</a>)}
          </div>
        </Panel>
        {data.problems.length > 0 && (
          <Panel title="Needs you" sub="each with its fix">
            <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 8 }}>
              {data.problems.map(p => (
                <li key={p.id} className={styles.row} style={{ gap: 12, flexWrap: 'wrap' }}>
                  <span style={{ flex: 1, minWidth: 200 }}>{p.text}</span>
                  {p.fix && <button type="button" className={`${styles.btn} ${styles.btnPri}`} disabled={busy !== ''} onClick={() => void fix(p)} style={{ minHeight: 44 }}>
                    {busy === p.id ? 'Working…' : p.fix.kind === 'restart' ? `Restart ${p.fix.unit}` : p.fix.kind === 'security-updates' ? 'Apply security updates' : p.fix.label}</button>}
                </li>
              ))}
            </ul>
          </Panel>
        )}
        <Panel title="Services" sub={`${rd.services.filter(s => s.ok).length} of ${rd.services.length} running`}>
          <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 6 }}>
            {rd.services.map(s => (
              <li key={s.unit} className={styles.row} style={{ gap: 10 }}>
                <span className="font-mono" style={{ flex: 1 }}>{s.unit}</span>
                <Pill tone={s.ok ? 'good' : 'warn'}>{s.state}</Pill>
                <button type="button" className={styles.btn} disabled={busy !== ''} onClick={() => void fix({ id: `svc:${s.unit}`, text: '', fix: { kind: 'restart', unit: s.unit } })} aria-label={`Restart ${s.unit}`}>Restart</button>
              </li>
            ))}
            {rd.services.length === 0 && <li className={styles.empty}>No known service was found.</li>}
          </ul>
        </Panel>
        <Panel title="Backup, updates and login">
          <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 8, fontSize: 14 }}>
            <li><strong>TKLBAM backup:</strong> {rd.tklbam.state === 'none' ? 'not installed' : rd.tklbam.state === 'ok' ? 'set up' : 'not set up'}{rd.tklbam.detail ? ` · ${rd.tklbam.detail}` : ''}</li>
            <li><strong>Security updates:</strong> {rd.securityPending === 0 ? 'none waiting' : `${rd.securityPending} waiting`}. Applied with Debian's own security policy, the one TurnKey uses.</li>
            <li><strong>First-boot login:</strong> kept in the vault as <code>{data.appliance.vaultItem}</code>. <Link href="/settings/secrets" style={{ color: 'var(--accent)' }}>Open the vault</Link>.</li>
          </ul>
        </Panel>
      </>)}
    </Page>
  )
}
