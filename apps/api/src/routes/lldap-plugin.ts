// =============================================================================
//  HyperProx — LLDAP plug-in routes (/api/plugins/lldap)
//
//  Roles (lib/roles.ts): everything here is admin, reads included. The gallery card (/api/plugins/lldap/data) stays a
//  viewer read and carries counts only.
//    GET  /overview   people with their groups, groups with member counts, what is wrong with a fix for each. Names
//                     people, so admin only. No address, login or password is in the answer.
//    POST /actions    add-user, delete-user, add-to-group, remove-from-group, create-group, create-sso-groups,
//                     set-email, reset-password. A signed-in admin's act: an API token is refused by name here and in the
//                     gate, the page confirms it first (the gate enforces it), and the action is audited before it
//                     runs; when the audit cannot be written, nothing is done.
//  Using LLDAP as HyperProx's sign-in is POST /api/sso/connect/lldap (routes/sso.ts), the owner's act.
// =============================================================================

import { buildSsoPluginRoutes } from '../lib/sso-plugins/common'
import { lldapService } from '../lib/lldap'

export const lldapRoutes = buildSsoPluginRoutes({ label: 'LLDAP', service: lldapService })
