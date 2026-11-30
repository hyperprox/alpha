'use client'

// Add a server: name and address, an admin token made on that server, the token pasted straight into the vault,
// and (optionally) the nodes' login, then one Connect, confirmed once. HyperProx verifies the certificate
// and every node's host key by itself where it has evidence (Tailscale, WireGuard, the cluster's own record), saves
// the login where a key is verified, installs monitoring and checks Send files. Only when it has no evidence for the
// certificate does it show the fingerprint to compare. Then a hardware scan.

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { apiJson, atLeast } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useClusters } from '@/lib/clusters'
import { INPUT, LABEL, Notice, CopyButton, BusyNote } from '@/components/vault/ui'
import { Page, HudHeader, styles } from '@/components/visual/kit'
import { HardwareScan } from '@/components/clusters/HardwareScan'
import { MonitoringSetup } from '@/components/clusters/MonitoringSetup'
import { SendFilesButton } from '@/components/clusters/SendFiles'
import { leftovers } from '@/lib/add-server-leftovers'

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <section className={`${styles.panel} flex flex-col gap-3 min-w-0`}>
      <span className="font-mono font-bold" style={{ fontSize: 12, color: 'var(--accent)' }}>STEP {n}</span>
      <h2 className={styles.panelTitle} style={{ margin: 0 }}>{title}</h2>
      {children}
    </section>
  )
}

const Code = ({ lines }: { lines: string[] }) => (
  <div className="flex flex-col gap-2">
    <pre className="rounded-lg p-3 overflow-x-auto font-mono text-xs" style={{ background: 'var(--ground-deep)', color: 'var(--text-bright)', border: '1px solid var(--border-dim)' }}>{lines.join('\n')}</pre>
    <div><CopyButton text={lines.join('\n')} label="Copy commands" /></div>
  </div>
)

interface Cert { fingerprint: string; subject: string; issuer: string; validFrom: string; validTo: string; altNames: string[] }
interface Setup { certificate: string; nodes: Array<{ node: string; key: string; how: string; login: string }>; monitoring: string | null; sending: string | null }

export default function AddServerPage() {
  const { role } = useSession()
  const router = useRouter()
  const { commands, clusters, reload } = useClusters()
  const [monitoringOpen, setMonitoringOpen] = useState(false)
  const [name, setName] = useState('')
  const [address, setAddress] = useState('')
  const [port, setPort] = useState('8006')
  const [note, setNote] = useState('')
  const [tokenId, setTokenId] = useState('hyperprox@pve!main')
  const [secret, setSecret] = useState('')
  const [cert, setCert] = useState<Cert | null>(null)
  const [why, setWhy] = useState<string | null>(null)
  const [matches, setMatches] = useState(false)
  const [nodeUser, setNodeUser] = useState('root')
  const [nodePw, setNodePw] = useState('')
  const [nodeKey, setNodeKey] = useState('')
  const [monitoring, setMonitoring] = useState(true)
  const [sending, setSending] = useState(true)
  const [setup, setSetup] = useState<Setup | null>(null)
  const [preview, setPreview] = useState<{ certificate: Cert; connectingTo: { device: string; owner: string | null } | null; why: string | null; monitoring: string[]; hash: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [previewErr, setPreviewErr] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const [added, setAdded] = useState<{ id: string; name: string; nodes: string[]; version: string } | null>(null)

  // A different address or port means a different certificate: any manual compare starts again.
  useEffect(() => { setCert(null); setWhy(null); setMatches(false); setPreview(null); setPreviewErr(null) }, [address, port])

  // Before the password: what is at that address and what would be installed, shown in the same form. Reads only:
  // no token, no login. Connect sends back its hash, so nothing different from what is shown here can be done.
  useEffect(() => {
    const a = address.trim()
    if (!a || !/^\d+$/.test(port)) return
    const t = setTimeout(async () => {
      const r = await apiJson<{ data: { certificate: Cert; connectingTo: { device: string; owner: string | null } | null; why: string | null; monitoring: string[]; hash: string } }>('/api/clusters/add-preview', 'POST', { address: a, port: Number(port) })
      if (!r.ok) { setPreviewErr(`Cannot reach ${a}:${port}: ${r.error ?? 'no answer'}`); return }
      setPreviewErr(null)
      const d = r.body!.data
      setPreview(d)
      if (!d.connectingTo) { setCert(d.certificate); setWhy(d.why) }
    }, 700)
    return () => clearTimeout(t)
  }, [address, port, retry])

  // Connect starts the add as a job (confirmed once); the page polls until it answers. Pressing Connect again
  // for the same server while it runs joins the same job, and after a stop part way it picks up where it stopped.
  const connect = async () => {
    setBusy('connect'); setErr(null)
    const login = nodePw || nodeKey.trim() ? { username: nodeUser.trim(), ...(nodeKey.trim() ? { privateKey: nodeKey } : { password: nodePw }) } : undefined
    const start = await apiJson<{ data: { jobId: string } }>('/api/clusters', 'POST', {
      name: name.trim(), address: address.trim(), port: Number(port), note, tokenId: tokenId.trim(), tokenSecret: secret.trim(),
      ...(cert && matches ? { fingerprint: cert.fingerprint } : {}), login, monitoring, sending, previewHash: preview?.hash,
    })
    if (!start.ok) { setBusy(null); setErr(start.error ?? 'Could not add the server'); return }
    let answer: { status: number; body: any } | null = null
    for (let i = 0; i < 600 && !answer; i++) {
      await new Promise(r => setTimeout(r, 1500))
      const j = await apiJson<{ data: { status: string; answer?: { status: number; body: any } } }>(`/api/clusters/add-jobs/${start.body!.data.jobId}`)
      if (j.ok && j.body!.data.status !== 'running') answer = j.body!.data.answer ?? null
    }
    setBusy(null)
    if (!answer) { setErr('Adding is taking very long. Look at the Command center in a minute; pressing Connect again picks up where it stopped.'); return }
    const b = answer.body ?? {}
    if (answer.status >= 300) {
      // No evidence for the certificate: show it, say why in one sentence, and let the owner compare it once.
      if (b.code === 'cert_manual' && b.certificate) { setCert(b.certificate); setWhy(b.error ?? null); setMatches(false); return }
      setErr(b.error ?? 'Could not add the server')
      if (b.code === 'cert_changed') { setCert(null); setMatches(false) }
      return
    }
    setSecret(''); setNodePw(''); setNodeKey('')
    const d = b.data
    setSetup(d.setup ?? null)
    setAdded({ id: d.cluster.id, name: d.cluster.name, nodes: d.nodes, version: d.version })
    void reload()
  }

  if (!atLeast(role, 'admin')) return <Page><Notice kind="warn">Adding a server needs the admin role.</Notice></Page>

  const ready = name.trim() && address.trim() && /^\d+$/.test(port) && tokenId.trim() && secret.trim() && preview && (!cert || matches)

  return (
    <Page>
      <HudHeader level={2} eyebrow="Command center · new server" title="Add a server" icon="router" label="Add a server"
        chips={[{ label: 'Step', value: added ? 'Done' : ready ? 'Connect' : 'Fill in', tone: added ? 'good' : 'accent' }]}
        actions={<Link href="/clusters" className={`${styles.btn} ${styles.btnGhost} inline-flex items-center`}>‹ Command center</Link>}>
        <p className="text-sm" style={{ color: 'var(--text-soft)' }}>
          A standalone Proxmox server or a whole cluster, managed from here beside your home cluster. It is never joined to your cluster.
          The key goes straight into the vault and never touches a file.
        </p>
      </HudHeader>
      <div className="max-w-3xl w-full flex flex-col gap-4">

        {added ? (
          <section className={`${styles.panel} ${styles.remote} flex flex-col gap-3`} style={{ borderColor: 'var(--remote)', borderTopWidth: 3 }}>
            <h2 className={styles.panelTitle} style={{ margin: 0 }}>{added.name} is connected</h2>
            <p className="text-sm" style={{ color: 'var(--text)' }}>Proxmox {added.version}, {added.nodes.length} {added.nodes.length === 1 ? 'node' : 'nodes'} ({added.nodes.join(', ')}). The token is in the vault and the certificate is pinned.</p>
            {setup && (
              <ul className="text-sm flex flex-col gap-1" style={{ color: 'var(--text)' }}>
                <li>{setup.certificate}</li>
                {setup.nodes.map(n => <li key={n.node}><b>{n.node}</b>: {n.key === 'verified' || n.key === 'already' ? 'host key verified' : n.key === 'blocked' ? 'host key refused' : 'host key not verified yet'}{n.login === 'saved' ? ', login saved' : ''}. <span style={{ color: 'var(--text-muted)' }}>{n.how}</span></li>)}
                {setup.monitoring && <li>{setup.monitoring}</li>}
                {setup.sending && <li>{setup.sending}</li>}
              </ul>
            )}
            <h3 className="font-display font-semibold" style={{ fontSize: 17, color: 'var(--text-bright)' }}>What HyperProx can see on it</h3>
            <HardwareScan clusterId={added.id} kind="remote" />
            {(() => {
              const cluster = clusters?.find(x => x.id === added.id)
              const left = leftovers(setup, !!cluster && Object.values(cluster.monitoring ?? {}).some(m => m?.nodeExporter))
              if (!left.keys.length && !left.monitoring && !left.sending) return <p className="text-sm" style={{ color: 'var(--good)' }}>Nothing is left to do for this server.</p>
              return (
                <div className="flex flex-col gap-2 rounded-[10px] border p-3" style={{ borderColor: 'var(--warn)' }}>
                  <p className="text-sm font-semibold" style={{ color: 'var(--warn)' }}>Still to do</p>
                  {left.keys.length > 0 && (
                    <div className="flex gap-2 items-center flex-wrap text-sm" style={{ color: 'var(--text)' }}>
                      <span>Host key not verified: {left.keys.join(', ')}.</span>
                      <Link href={`/clusters/${added.id}?tab=settings`} className={`${styles.btn} inline-flex items-center`}>Verify the keys</Link>
                    </div>
                  )}
                  {left.monitoring && cluster && (
                    <div className="flex flex-col gap-2 text-sm" style={{ color: 'var(--text)' }}>
                      <div className="flex gap-2 items-center flex-wrap"><span>{left.monitoring}</span>
                        <button type="button" className={styles.btn} onClick={() => setMonitoringOpen(o => !o)} aria-expanded={monitoringOpen}>{monitoringOpen ? 'Hide monitoring setup' : 'Set up monitoring'}</button></div>
                      {monitoringOpen && <MonitoringSetup c={cluster} onChanged={() => { void reload() }} />}
                    </div>
                  )}
                  {left.sending && (
                    <div className="flex gap-2 items-center flex-wrap text-sm" style={{ color: 'var(--text)' }}>
                      <span>{left.sending}</span>
                      <SendFilesButton clusterId={added.id} clusterName={added.name} compact />
                    </div>
                  )}
                </div>
              )
            })()}
            <div className="flex gap-2 flex-wrap">
              <button onClick={() => router.push(`/clusters/${added.id}?tab=settings`)} className={`${styles.btn} ${styles.btnPri}`}>Edit page</button>
              <button onClick={() => router.push(`/clusters/${added.id}`)} className={`${styles.btn} ${styles.btnGhost}`} style={{ borderColor: 'var(--remote)', color: 'var(--remote)' }}>Open {added.name}</button>
            </div>
          </section>
        ) : (
          <>
            <Step n={1} title="Name and address">
              <div><label style={LABEL}>Name (shown on every page while it is open)</label><input style={INPUT} value={name} maxLength={60} placeholder="Remote server" onChange={e => setName(e.target.value)} /></div>
              <div className="grid gap-3" style={{ gridTemplateColumns: 'minmax(0,1fr) 7rem' }}>
                <div><label style={LABEL}>Address: its Tailscale name or IP, a WireGuard address, or any address HyperProx can reach</label><input style={INPUT} value={address} placeholder="pve1.example" onChange={e => setAddress(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} /></div>
                <div><label style={LABEL}>Port</label><input style={INPUT} value={port} inputMode="numeric" onChange={e => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))} /></div>
              </div>
              <div><label style={LABEL}>Note (optional)</label><input style={INPUT} value={note} maxLength={500} onChange={e => setNote(e.target.value)} /></div>
              {previewErr && <Notice kind="error">{previewErr} <button type="button" onClick={() => { setPreviewErr(null); setRetry(n => n + 1) }} className={styles.btn}>Try again</button></Notice>}
              {cert && (
                <div className="flex flex-col gap-2 rounded-[10px] border p-3" style={{ borderColor: 'var(--warn)' }}>
                  <p className="text-sm font-semibold" style={{ color: 'var(--warn)' }}>Required: compare this server&apos;s certificate</p>
                  {why && <p className="text-sm" style={{ color: 'var(--text)' }}>{why}</p>}
                  <div className="font-mono text-sm break-all" style={{ color: 'var(--remote)' }}>{cert.fingerprint}</div>
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>For {cert.altNames.join(', ') || cert.subject} · issued by {cert.issuer} · valid until {cert.validTo}. In its Shell:</p>
                  <Code lines={['openssl x509 -noout -fingerprint -sha256 -in /etc/pve/local/pveproxy-ssl.pem 2>/dev/null || openssl x509 -noout -fingerprint -sha256 -in /etc/pve/local/pve-ssl.pem']} />
                  <label className="flex gap-2 items-start text-sm" style={{ color: 'var(--text)' }}>
                    <input type="checkbox" checked={matches} onChange={e => setMatches(e.target.checked)} className="mt-1" />
                    <span>I compared it: it matches the fingerprint that server shows. HyperProx will refuse the connection if it ever changes.</span>
                  </label>
                </div>
              )}
            </Step>

            <Step n={2} title="Make an admin key on that server">
              <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
                Paste these into that server&apos;s Shell (in its own Proxmox page: the node, then Shell). The key has full administrator rights,
                the same as you have at home. The last command prints the secret once: copy it for step 3.
              </p>
              <Code lines={commands.length ? commands : ['pveum user add hyperprox@pve --comment "HyperProx"', 'pveum aclmod / -user hyperprox@pve -role Administrator', 'pveum user token add hyperprox@pve main --privsep 0']} />
            </Step>

            <Step n={3} title="Paste the key">
              <div><label style={LABEL}>Token ID</label><input style={INPUT} value={tokenId} onChange={e => setTokenId(e.target.value)} autoCapitalize="none" spellCheck={false} /></div>
              <div><label style={LABEL}>Token secret (the &quot;value&quot; line)</label><input style={INPUT} type="password" autoComplete="off" value={secret} onChange={e => setSecret(e.target.value)} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" /></div>
              <p className="text-sm font-semibold" style={{ color: 'var(--good)' }}>Saved to the vault when you press Connect. Not in a file, not in the database, not in the logs.</p>
            </Step>

            <Step n={4} title="Sign in to its nodes, once (optional)">
              <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
                The login you use for SSH on that server&apos;s nodes, usually root. HyperProx checks each node&apos;s identity by itself and sends the login only to a node it has verified, then keeps it in the vault.
                Leave it empty to add the server without node work.
              </p>
              <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(12rem,1fr))' }}>
                <div><label style={LABEL}>User</label><input style={INPUT} value={nodeUser} onChange={e => setNodeUser(e.target.value)} autoCapitalize="none" spellCheck={false} /></div>
                <div><label style={LABEL}>Password</label><input style={INPUT} type="password" autoComplete="off" value={nodePw} onChange={e => setNodePw(e.target.value)} /></div>
              </div>
              <details><summary className="text-sm cursor-pointer" style={{ color: 'var(--text-muted)' }}>Use a private key instead</summary>
                <textarea style={{ ...INPUT, height: 90, padding: 8, fontFamily: 'var(--font-mono)', fontSize: 12 }} value={nodeKey} onChange={e => setNodeKey(e.target.value)} /></details>
              <label className="flex gap-2 items-start text-sm" style={{ color: 'var(--text)' }}><input type="checkbox" className="mt-1" checked={monitoring} onChange={e => setMonitoring(e.target.checked)} /><span>Install monitoring on its nodes{preview ? `: ${preview.monitoring.join(' ')}` : ' (node_exporter only; nothing is upgraded or removed)'}</span></label>
              <label className="flex gap-2 items-start text-sm" style={{ color: 'var(--text)' }}><input type="checkbox" className="mt-1" checked={sending} onChange={e => setSending(e.target.checked)} /><span>Check that Send files can reach it</span></label>
              {preview?.connectingTo && <p className="text-sm font-semibold" style={{ color: 'var(--good)' }}>Connecting to {preview.connectingTo.device}{preview.connectingTo.owner ? ` owned by ${preview.connectingTo.owner}` : ''}.</p>}
              {err && <Notice kind="error">{err}</Notice>}
              {!ready && busy === null && <p className="text-sm" style={{ color: 'var(--text-muted)' }}>Connect turns on when {[!name.trim() && 'the name', !address.trim() && 'the address', !tokenId.trim() && 'the token ID', !secret.trim() && 'the token secret', address.trim() && !preview && !previewErr && 'the address check finishes', previewErr && 'the address can be reached', cert && !matches && 'you have compared the certificate (step 1)'].filter(Boolean).join(', ') || 'everything above is filled in'}.</p>}
              <div><button disabled={!ready || busy !== null} onClick={connect} className={`${styles.btn} ${styles.btnPri}`}>{busy === 'connect' ? 'Connecting and setting up…' : 'Connect'}</button></div>
              {busy === 'connect' && <BusyNote>Checking the certificate, the token and each node. This can take a minute.</BusyNote>}
            </Step>
          </>
        )}
      </div>
    </Page>
  )
}
