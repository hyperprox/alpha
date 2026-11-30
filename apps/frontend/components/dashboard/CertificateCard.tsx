'use client'

// =============================================================================
//  HyperProx: "Replace the browser warning" card on the Dashboard
//
//  The installer makes a self-signed certificate, so a browser warns until the page is opened by a name that has a
//  real one. A browser cannot say which certificate it was given, but a certificate for a bare IP address is
//  practically always the installer's, so the card shows only then: an owner or admin, on https, at an IP address.
//  It opens the Certificates page, where HyperProx's own certificate is issued. "Not now" hides it on this browser.
// =============================================================================

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { atLeast } from '@/lib/api'
import { useSession } from '@/lib/session'
import { GhostButton } from '@/components/vault/ui'
import { Panel } from '@/components/visual/kit'

const KEY = 'hpx-cert-card-dismissed'
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/

/** Whether a host name is a bare address, the case a public certificate cannot cover. */
export function isBareAddress(host: string): boolean {
  return IPV4.test(host) || (host.startsWith('[') && host.endsWith(']'))
}

/** Whether the card applies to this page address and role. Exported for the tests. */
export function showsCertificateCard(loc: { protocol: string; hostname: string }, role: string | undefined, dismissed: boolean): boolean {
  return !dismissed && loc.protocol === 'https:' && isBareAddress(loc.hostname) && atLeast(role as any, 'admin')
}

export function CertificateCard() {
  const { role } = useSession()
  const [show, setShow] = useState(false)
  useEffect(() => {
    let dismissed = false
    try { dismissed = localStorage.getItem(KEY) === '1' } catch { /* the card simply shows */ }
    setShow(showsCertificateCard(window.location, role, dismissed))
  }, [role])
  if (!show) return null
  return (
    <Panel title="Get rid of the browser warning" sub="HyperProx is opened by its address, with the installer's own certificate">
      <p className="text-sm" style={{ margin: '0 0 10px', color: 'var(--text-soft)' }}>
        Your browser warns about this page because the certificate the installer made is not one it trusts. Give HyperProx a
        name and a real certificate and the warning goes away. The Certificates page does it for you.
      </p>
      <div className="flex flex-wrap gap-2">
        <Link href="/certificates" className="inline-flex items-center" style={{ color: 'var(--accent)', minHeight: 36 }}>Open Certificates &rarr;</Link>
        <GhostButton type="button" onClick={() => { try { localStorage.setItem(KEY, '1') } catch { /* hides until reload */ } setShow(false) }}>Not now</GhostButton>
      </div>
    </Panel>
  )
}
