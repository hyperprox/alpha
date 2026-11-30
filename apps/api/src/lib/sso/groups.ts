// =============================================================================
//  HyperProx — Single sign-on: directory groups to HyperProx roles
//
//  Pure functions. A person gets the HIGHEST role any of their groups gives, and never more than admin: the owner is a
//  vault account, not something a directory can hand out. No matching group and no default role means no access.
// =============================================================================

import { SSO_ROLES, type SsoRole } from './config'

const RANK: Record<SsoRole, number> = { viewer: 0, operator: 1, admin: 2 }

/** "cn=Admins, ou=groups ,dc=x" → "cn=admins,ou=groups,dc=x": spaces around the separators and case do not matter. */
export function canonicalDn(v: string): string {
  return v.split(',').map(p => p.trim().replace(/\s*=\s*/, '=')).join(',').toLowerCase()
}
const looksLikeDn = (v: string) => /^(cn|ou|uid|dc|o)\s*=\s*[^=]+/i.test(v.trim())

/** The group names a value stands for: itself, and, when it is a DN, its first name part (cn=admins,ou=... → admins). */
function keysOf(v: string): { full: string; short: string | null } {
  const t = v.trim()
  if (!looksLikeDn(t)) return { full: t.toLowerCase(), short: null }
  const first = t.split(',')[0].split('=')
  return { full: canonicalDn(t), short: first.length > 1 ? first.slice(1).join('=').trim().toLowerCase() : null }
}

/** A provider's group claim as a list of strings: an array, or one string separated by commas / spaces / lines. */
export function groupsFromClaim(v: unknown): string[] {
  const out: string[] = []
  const push = (x: unknown) => { if (typeof x === 'string' && x.trim()) out.push(x.trim().slice(0, 400)) }
  if (Array.isArray(v)) for (const x of v.slice(0, 500)) push(x)
  else if (typeof v === 'string') for (const x of v.split(/[,\n]|\s{2,}/).slice(0, 500)) push(x)
  return out
}

/**
 * The role these groups give, or the default, or null (refused).
 * A mapping written as a full DN matches that group only; a plain name matches a group of that name, or a DN whose first
 * part is that name.
 */
export function roleForGroups(groups: string[], mapping: Record<SsoRole, string[]>, defaultRole: SsoRole | null): SsoRole | null {
  const have = groups.map(keysOf)
  let best: SsoRole | null = null
  for (const role of SSO_ROLES) {
    for (const wanted of mapping[role] ?? []) {
      const w = keysOf(wanted)
      const hit = have.some(h => (w.short !== null ? h.full === w.full : h.full === w.full || h.short === w.full))
      if (hit && (best === null || RANK[role] > RANK[best])) best = role
    }
  }
  return best ?? defaultRole
}
