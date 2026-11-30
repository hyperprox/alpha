'use client'

// =============================================================================
//  Create from template: one form, a plan you can read, then a tracked job with live output.
//  The server holds the plan; Create sends only its id, and the page confirms the action first.
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react'
import { apiJson, failureText } from '@/lib/api'
import { styles } from '@/components/visual/kit'
import { ModalFrame } from '@/components/layout/ModalFrame'
import { JobView } from './shared'
import s from './templates.module.css'

interface Options {
  node: string
  recommendation: { node: string; reason: string; storage: string } | null
  nodes: Array<{ node: string; online: boolean; bridges: Array<{ iface: string; cidr?: string; gateway?: string }>; verdict: { eligible: boolean; why: string[]; notes: string[] } | null; storages: Array<{ storage: string; type: string; content: string[]; freeGb: number; shared: boolean }> }>
  proposal: { vmid: number; ip: string; gateway?: string; bridge: string; dns: string[]; vlan?: number; label: string; warnings: string[] } | null
  naming: { saved: boolean }
  backupJobs: Array<{ id: string; schedule: string; comment: string }>
  haAvailable: boolean
  vaultOpen: boolean
}

export function CreateWizard({ kind, source, sourceName, fit, onClose }: { kind: 'ct' | 'vm'; source: string; sourceName: string; fit?: { href: string; label: string; status: 'now' | 'later'; generic: boolean }; onClose: (created?: boolean) => void }) {
  const [opt, setOpt] = useState<Options | null>(null)
  const [err, setErr] = useState('')
  const [f, setF] = useState({
    node: '', name: '', vmid: '', cores: kind === 'ct' ? '1' : '2', memoryMb: kind === 'ct' ? '512' : '2048', diskGb: kind === 'ct' ? '8' : '', storage: '', bridge: '', ip: 'dhcp', gateway: '', dns: '', vlan: '',
    namingConfirm: '', access: 'ssh-key', ciUser: '', publicKey: '', start: true, ha: false, backupJob: '', linked: false,
  })
  const [step, setStep] = useState<'form' | 'plan' | 'run'>('form')
  const [plan, setPlan] = useState<{ planId: string; lines: string[]; warnings: string[]; vault: string | null } | null>(null)
  const [problems, setProblems] = useState<string[]>([])
  const [jobId, setJobId] = useState('')
  const [busy, setBusy] = useState(false)
  const [ended, setEnded] = useState<'done' | 'failed' | ''>('')
  const seq = useRef(0)
  const set = (k: string, v: string | boolean) => setF(x => ({ ...x, [k]: v }))

  const load = useCallback(async (node?: string) => {
    const n = ++seq.current
    const q = new URLSearchParams({ kind, cores: f.cores || '1', memoryMb: f.memoryMb || '512', diskGb: f.diskGb || '8', ...(node ? { node } : {}) })
    const r = await apiJson(`/api/templates/create/options?${q}`)
    if (n !== seq.current) return
    if (!r.ok) { setErr(failureText(r.body?.error ?? 'HyperProx could not read the cluster.')); return }
    const o: Options = r.body.data
    setErr(''); setOpt(o)
    const nd = o.nodes.find(x => x.node === o.node)
    setF(x => ({
      ...x, node: o.node,
      vmid: String(o.proposal?.vmid ?? x.vmid), ip: o.proposal?.ip ?? 'dhcp', gateway: o.proposal?.gateway ?? '', dns: o.proposal?.dns?.join(' ') ?? '',
      bridge: o.proposal?.bridge ?? nd?.bridges[0]?.iface ?? '', vlan: o.proposal?.vlan ? String(o.proposal.vlan) : '',
      storage: nd?.storages.find(st => st.storage === (o.recommendation?.node === o.node ? o.recommendation.storage : ''))?.storage ?? nd?.storages.find(st => st.content.includes(kind === 'ct' ? 'rootdir' : 'images'))?.storage ?? '',
      namingConfirm: '',
    }))
  }, [kind]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [load])

  const node = opt?.nodes.find(n => n.node === f.node)
  const stores = (node?.storages ?? []).filter(st => st.content.includes(kind === 'ct' ? 'rootdir' : 'images'))

  const review = async () => {
    setBusy(true); setProblems([])
    const r = await apiJson('/api/templates/create/plan', 'POST', {
      kind, source, ...f, vmid: Number(f.vmid), cores: Number(f.cores), memoryMb: Number(f.memoryMb), diskGb: f.diskGb ? Number(f.diskGb) : undefined, vlan: f.vlan ? Number(f.vlan) : undefined,
      access: kind === 'ct' && f.access === 'ssh-key' ? 'ssh-key' : f.access,
    })
    setBusy(false)
    if (r.ok) { setPlan(r.body.data); setStep('plan') }
    else setProblems(r.body?.problems ?? [failureText(r.body?.error ?? 'The plan could not be checked.')])
  }
  const create = async () => {
    if (!plan) return
    setBusy(true)
    const r = await apiJson('/api/templates/create/apply', 'POST', { planId: plan.planId })
    setBusy(false)
    if (r.ok) { setJobId(r.body.data.jobId); setStep('run') }
    else if (r.code !== 'confirm_cancelled') setProblems([failureText(r.body?.error ?? 'It could not be started.')])
  }

  const input = (k: string, label: string, p: { type?: string; placeholder?: string; wide?: boolean; hint?: string } = {}) => (
    <div className={`${s.field} ${p.wide ? s.wide : ''}`}>
      <label htmlFor={`cw-${k}`}>{label}</label>
      <input id={`cw-${k}`} className={s.input} type={p.type ?? 'text'} value={(f as any)[k]} placeholder={p.placeholder} onChange={e => set(k, e.target.value)} autoCapitalize="off" spellCheck={false} />
      {p.hint && <span className={s.note}>{p.hint}</span>}
    </div>
  )

  return (
    <ModalFrame label={`Create from ${sourceName}`} onClose={() => onClose(ended === 'done')} width="sm:max-w-3xl"
      header={<div style={{ padding: '14px 20px' }}><h2 className="font-display" style={{ margin: 0, fontSize: 22, color: 'var(--text-bright)' }}>Create {kind === 'ct' ? 'a container' : 'a VM'} from {sourceName}</h2></div>}
      footer={<div className={s.chips} style={{ padding: '12px 20px', justifyContent: 'flex-end' }}>
        {step === 'form' && <><button type="button" className={styles.btn} onClick={() => onClose()}>Cancel</button><button type="button" className={`${styles.btn} ${styles.btnPri}`} disabled={busy || !opt} onClick={review}>{busy ? 'Checking…' : 'Review the plan'}</button></>}
        {step === 'plan' && <><button type="button" className={styles.btn} onClick={() => setStep('form')}>Back</button><button type="button" className={`${styles.btn} ${styles.btnPri}`} disabled={busy} onClick={create}>Create</button></>}
        {step === 'run' && <button type="button" className={`${styles.btn} ${styles.btnPri}`} onClick={() => onClose(ended === 'done')}>{ended ? 'Close' : 'Close (it keeps running)'}</button>}
      </div>}>
      {err && <p className={s.bad} role="alert">{err}</p>}
      {!opt && !err && <p className={s.note}>Reading the cluster…</p>}
      {opt && step === 'form' && (
        <div style={{ display: 'grid', gap: 16 }}>
          {opt.recommendation && <p className={s.good}>HyperProx suggests <strong>{opt.recommendation.node}</strong>: {opt.recommendation.reason.replace(/^[^:]+: /, '')}.</p>}
          <div className={s.form}>
            <div className={s.field}><label htmlFor="cw-node">Node</label>
              <select id="cw-node" className={s.input} value={f.node} onChange={e => load(e.target.value)}>{opt.nodes.filter(n => n.online).map(n => <option key={n.node} value={n.node}>{n.node}{n.node === opt.recommendation?.node ? ' (suggested)' : ''}{n.verdict && !n.verdict.eligible ? ' - tight' : ''}</option>)}</select>
              {node?.verdict && !node.verdict.eligible && <span className={s.note}>{node.verdict.why.join(' ')}</span>}</div>
            {input('name', 'Name', { placeholder: 'web-1' })}
            {input('vmid', 'ID', { type: 'number', hint: opt.proposal ? `Suggested by ${opt.proposal.label}.` : undefined })}
            {input('cores', 'Cores', { type: 'number' })}
            {input('memoryMb', 'Memory (MB)', { type: 'number' })}
            {input('diskGb', kind === 'ct' ? 'Disk (GB)' : 'Grow disk to (GB, optional)', { type: 'number' })}
            <div className={s.field}><label htmlFor="cw-storage">Storage</label>
              <select id="cw-storage" className={s.input} value={f.storage} onChange={e => set('storage', e.target.value)}><option value="">{kind === 'vm' ? 'Same as the template' : 'Pick one'}</option>{stores.map(st => <option key={st.storage} value={st.storage}>{st.storage} · {st.freeGb} GB free</option>)}</select></div>
            <div className={s.field}><label htmlFor="cw-bridge">Network bridge</label>
              <select id="cw-bridge" className={s.input} value={f.bridge} onChange={e => set('bridge', e.target.value)}>{(node?.bridges ?? []).map(b => <option key={b.iface} value={b.iface}>{b.iface}{b.cidr ? ` (${b.cidr})` : ''}</option>)}</select></div>
            {input('ip', 'Address', { placeholder: 'dhcp or 192.0.2.10/24', hint: opt.naming.saved ? 'From your naming settings.' : 'No naming rule is saved, so the next free ID is used. Set one in Settings, Naming and addresses.' })}
            {input('gateway', 'Gateway')}
            {input('dns', 'DNS servers')}
            {input('vlan', 'VLAN tag (optional)', { type: 'number' })}
            {input('namingConfirm', 'Type DHCP or the address to go outside your naming rule', { wide: true })}
          </div>
          {opt.proposal?.warnings.map(w => <p key={w} className={s.warn}>{w}</p>)}
          <fieldset style={{ border: '1px solid var(--border-dim)', borderRadius: 10, padding: 12, display: 'grid', gap: 12 }}>
            <legend className={s.lbl}>Login</legend>
            <div className={s.form}>
              <div className={s.field}><label htmlFor="cw-access">How you will sign in</label>
                <select id="cw-access" className={s.input} value={f.access} onChange={e => set('access', e.target.value)}>
                  <option value="ssh-key">SSH key (made for you and kept in the vault)</option><option value="password">Password (made for you and kept in the vault)</option><option value="both">Both</option><option value="none">Leave the login as it is</option></select></div>
              {kind === 'vm' && input('ciUser', 'User name (cloud-init)', { placeholder: 'debian' })}
              {f.access !== 'password' && f.access !== 'none' && input('publicKey', 'Use my own public key instead (optional)', { wide: true, placeholder: 'ssh-ed25519 AAAA…' })}
            </div>
            {!opt.vaultOpen && f.access !== 'none' && <p className={s.warn}>The vault is locked. Sign in again to unlock it, or the plan will be refused.</p>}
          </fieldset>
          <div className={s.form}>
            <label className={s.step}><input type="checkbox" checked={f.start} onChange={e => set('start', e.target.checked)} style={{ width: 20, height: 20 }} /> Start it when created</label>
            {opt.haAvailable && <label className={s.step}><input type="checkbox" checked={f.ha} onChange={e => set('ha', e.target.checked)} style={{ width: 20, height: 20 }} /> Add to high availability</label>}
            {kind === 'vm' && <label className={s.step}><input type="checkbox" checked={f.linked} onChange={e => set('linked', e.target.checked)} style={{ width: 20, height: 20 }} /> Linked clone (fast, shares the template's disk)</label>}
            {opt.backupJobs.length > 0 && <div className={s.field}><label htmlFor="cw-bk">Add to a backup job</label><select id="cw-bk" className={s.input} value={f.backupJob} onChange={e => set('backupJob', e.target.value)}><option value="">No</option>{opt.backupJobs.map(j => <option key={j.id} value={j.id}>{j.comment || j.id} {j.schedule && `(${j.schedule})`}</option>)}</select></div>}
          </div>
          {problems.length > 0 && <ul className={s.bad} role="alert" style={{ margin: 0, paddingLeft: 24 }}>{problems.map(p => <li key={p}>{p}</li>)}</ul>}
        </div>
      )}
      {step === 'plan' && plan && (
        <div style={{ display: 'grid', gap: 12 }}>
          <p className={s.note}>Nothing has been done yet. This is exactly what Create will do:</p>
          <ol className={s.plan}>{plan.lines.map(l => <li key={l}>{l}</li>)}</ol>
          {plan.warnings.map(w => <p key={w} className={s.warn}>{w}</p>)}
          {problems.length > 0 && <ul className={s.bad} role="alert" style={{ margin: 0, paddingLeft: 24 }}>{problems.map(p => <li key={p}>{p}</li>)}</ul>}
        </div>
      )}
      {step === 'run' && jobId && <JobView id={jobId} onEnd={j => setEnded(j.status === 'done' ? 'done' : 'failed')} />}
      {step === 'run' && ended === 'done' && fit && fit.status === 'now' && <p className={s.good} role="status" style={{ marginTop: 12 }}>{fit.generic ? 'This appliance has no plug-in of its own: ' : 'HyperProx has a plug-in for this app: '}<a href={fit.href} style={{ color: 'var(--accent)' }}>open the {fit.label}</a>. {fit.generic ? 'It reads the appliance and gives each problem a fix button.' : 'It connects by itself once the app answers.'}</p>}
    </ModalFrame>
  )
}
