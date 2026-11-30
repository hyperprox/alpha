// =============================================================================
//  HyperProx — Authentik plug-in routes (/api/plugins/authentik)
//
//  Roles (lib/roles.ts): everything here is admin, reads included. The gallery card (/api/plugins/authentik/data)
//  stays a viewer read and carries counts only.
//    GET  /overview   people (active or not, last sign-in, groups), groups, applications with their providers, the last
//                     day's sign-ins and failures, outposts and what is wrong with a fix for each. Names people.
//    POST /actions    add-user, set-active, add-to-group, create-group, recovery-link, create-sso-groups. A signed-in
//                     admin's act: an API token is refused by name here and in the gate, the page confirms it first,
//                     and the action is audited before it runs; when the audit cannot be written, nothing is done. A
//                     recovery link is returned once to the page and is never logged or audited.
//  Connecting HyperProx as an app is POST /api/sso/connect/authentik (routes/sso.ts), the owner's act.
// =============================================================================

import { buildSsoPluginRoutes } from '../lib/sso-plugins/common'
import { authentikService } from '../lib/authentik'

export const authentikRoutes = buildSsoPluginRoutes({ label: 'Authentik', service: authentikService })
