// When the Dashboard's certificate card applies (components/dashboard/CertificateCard.tsx), apart from the page.

import { atLeast } from './api'

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/

/** Whether a host name is a bare address, the case a public certificate cannot cover. */
export function isBareAddress(host: string): boolean {
  return IPV4.test(host) || (host.startsWith('[') && host.endsWith(']'))
}

/** Whether the card applies to this page address and role. Exported for the tests. */
export function showsCertificateCard(loc: { protocol: string; hostname: string }, role: string | undefined, dismissed: boolean): boolean {
  return !dismissed && loc.protocol === 'https:' && isBareAddress(loc.hostname) && atLeast(role as any, 'admin')
}
