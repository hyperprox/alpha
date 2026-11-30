// =============================================================================
//  HyperProx — Authelia plug-in routes (/api/plugins/authelia)
//
//  Roles (lib/roles.ts): everything here is admin, reads included. The gallery card (/api/plugins/authelia/data) stays
//  a viewer read and carries counts only.
//    GET  /overview   people (name, email, groups, disabled or not; never a password hash), the last day's sign-ins and
//                     failures, how the configuration looks, and what is wrong with a fix for each.
//    POST /actions    set-disabled, add-to-group, restart. A signed-in admin's act: an API token is refused by name here
//                     and in the gate, the page confirms it first, and the action is audited before it runs; when the
//                     audit cannot be written, nothing is done. The users file is backed up beside itself first.
//  Connecting HyperProx as an app is POST /api/sso/connect/authelia (routes/sso.ts), the owner's act.
// =============================================================================

import { buildSsoPluginRoutes } from '../lib/sso-plugins/common'
import { autheliaService } from '../lib/authelia'

export const autheliaRoutes = buildSsoPluginRoutes({ label: 'Authelia', service: autheliaService })
