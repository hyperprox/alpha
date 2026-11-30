// One Let's Encrypt contact, asked for once. The certificates policy's address wins when it is set;
// otherwise the address used last time in this browser is offered again.

const KEY = 'hyperprox.acmeEmail'

const valid = (s: unknown): s is string => typeof s === 'string' && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s.trim())

/** The contact to prefill: the policy's, else the last one used here, else null. Never throws. */
export async function savedAcmeEmail(): Promise<string | null> {
  try {
    const res = await fetch('/api/certs/overview')
    const json = await res.json().catch(() => null)
    const e = json?.data?.policy?.acme?.email
    if (valid(e)) return e.trim()
  } catch { /* the certificates page may not be available to this role */ }
  try {
    const e = window.localStorage.getItem(KEY)
    if (valid(e)) return e.trim()
  } catch { /* storage can be blocked */ }
  return null
}

/** Remember the contact for the next certificate request in this browser. */
export function rememberAcmeEmail(email: string): void {
  if (!valid(email)) return
  try { window.localStorage.setItem(KEY, email.trim()) } catch { /* storage can be blocked */ }
}
