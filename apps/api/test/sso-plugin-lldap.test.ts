// The LLDAP plug-in with a made-up LLDAP behind a fake fetch: the overview and its problems, every action (audited before
// it runs, read back after), a planted secret that must never appear anywhere, and "Connect as sign-in". Names are invented.
import { test } from "node:test"
import assert from "node:assert/strict"
import { LldapService, isWeakPassword, problemsOf } from "../src/lib/lldap/service"
import { lldapIo, ldapTarget, installLldapConnector } from "../src/lib/lldap"
import { ssoConnector, SsoConnectorRefusal, applyConnectorResult, DEFAULT_CONFIG } from "../src/lib/sso"
import { tileOf, detailOf } from "../src/plugins/lldap"

const MARK = "PLANT-MARKER-lldap-pw-9f3a"
const SETTINGS = { url: "http://lldap.example.lan:17170", username: "admin", password: MARK, base_dn: "dc=example,dc=com", ldap_url: "ldaps://lldap.example.lan:6360" }

interface U { id: string; email: string; displayName: string; groups: string[] }
function fakeLldap(opts: { mail?: boolean } = {}) {
  const st = { users: [{ id: "admin", email: "admin@example.com", displayName: "Admin", groups: ["lldap_admin"] }, { id: "sam", email: "", displayName: "Sam", groups: [] }] as U[], groups: [{ id: 1, name: "lldap_admin" }, { id: 2, name: "lldap_password_manager" }, { id: 3, name: "lldap_strict_readonly" }] as Array<{ id: number; name: string }>, log: [] as string[], nextId: 10 }
  const data = () => ({
    users: st.users.map(u => ({ id: u.id, email: u.email, displayName: u.displayName, creationDate: "2026-01-02T03:04:05Z", groups: u.groups.map(g => ({ id: 1, displayName: g })) })),
    groups: st.groups.map(g => ({ id: g.id, displayName: g.name, users: st.users.filter(u => u.groups.includes(g.name)).map(u => ({ id: u.id })) })),
  })
  const handle = (q: string, v: any) => {
    if (q.includes("createUser")) { st.log.push("createUser"); st.users.push({ id: v.u.id, email: v.u.email, displayName: v.u.displayName, groups: [] }); return { createUser: { id: v.u.id } } }
    if (q.includes("deleteUser")) { st.log.push("deleteUser"); st.users = st.users.filter(u => u.id !== v.u); return { deleteUser: { ok: true } } }
    if (q.includes("createGroup")) { st.log.push(`createGroup ${v.n}`); st.groups.push({ id: st.nextId++, name: v.n }); return { createGroup: { id: 1 } } }
    if (q.includes("addUserToGroup")) { st.log.push("addUserToGroup"); const g = st.groups.find(x => x.id === v.g)!; st.users.find(u => u.id === v.u)!.groups.push(g.name); return {} }
    if (q.includes("removeUserFromGroup")) { st.log.push("removeUserFromGroup"); const g = st.groups.find(x => x.id === v.g)!; const u = st.users.find(x => x.id === v.u)!; u.groups = u.groups.filter(x => x !== g.name); return {} }
    if (q.includes("updateUser")) { st.log.push("updateUser"); st.users.find(u => u.id === v.u.id)!.email = v.u.email; return {} }
    if (q.includes("user(userId")) { const u = st.users.find(x => x.id === v.u); return { user: u ? { email: u.email, groups: u.groups.map(g => ({ displayName: g })) } : null } }
    return data()
  }
  const fetchImpl = (async (url: string, init: any) => {
    const u = String(url)
    const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
    if (u.endsWith("/auth/simple/login")) return JSON.parse(init.body).password === MARK ? reply(200, { token: "tok-" + MARK + "-jwt", refreshToken: "r" }) : reply(401, { message: "bad login " + JSON.parse(init.body).password })
    if (init.headers.Authorization !== "Bearer tok-" + MARK + "-jwt") return reply(401, { message: "no token" })
    if (u.endsWith("/api/graphql")) { const b = JSON.parse(init.body); return reply(200, { data: handle(b.query, b.variables) }) }
    if (u.includes("/auth/reset/step1/")) return opts.mail ? reply(200, null) : reply(500, { message: "smtp not configured, token tok-" + MARK + "-jwt" })
    return reply(404, {})
  }) as unknown as typeof fetch
  return { st, fetchImpl }
}
function build(opts: { mail?: boolean; auditFails?: boolean; settings?: Record<string, string> } = {}) {
  const f = fakeLldap(opts)
  const audits: Array<{ a: string; d: any }> = []
  const settings = opts.settings ?? SETTINGS
  const svc = new LldapService({
    io: () => lldapIo(settings, f.fetchImpl), admin: async () => ({ user: settings.username, weakPassword: isWeakPassword(settings.password) }),
    signInConnected: async () => false,
    audit: async (a, d) => { if (opts.auditFails) throw new Error("database down"); audits.push({ a, d }); f.st.log.push(`audit ${a}`) },
  })
  return { ...f, svc, audits }
}

test("overview: people with groups, groups with counts, problems each with a fix, and nothing secret in it", async () => {
  const { svc } = build()
  const o = await svc.overview()
  assert.deepEqual(o.users.map(u => u.id), ["admin", "sam"])
  assert.deepEqual(o.groups.find(g => g.name === "lldap_admin"), { id: 1, name: "lldap_admin", members: 1, builtIn: true })
  const ids = o.problems.map(p => p.id)
  assert.ok(ids.includes("no-groups") && ids.includes("no-email:sam") && ids.includes("signin-off"), ids.join())
  assert.equal(o.problems.find(p => p.id === "no-email:sam")!.fix!.input, "email")
  assert.equal(o.problems.find(p => p.id === "signin-off")!.fix!.client, "connect-signin")
  assert.equal(o.problems[0].severity === "bad" || o.problems.every(p => p.severity === "warn"), true)
  assert.doesNotMatch(JSON.stringify(o), new RegExp(MARK + "|lldap\\.example|http://"))
})

test("a weak admin password is a problem with a reset-link fix, and only the word 'default' is said, never the password", async () => {
  const { svc } = build({ settings: { ...SETTINGS, password: "password" } })
  assert.equal(isWeakPassword("Password"), true)
  const f = fakeLldap()
  void f
  const p = problemsOf({ users: [], groups: [{ id: 1, name: "x", members: 0, builtIn: true }], adminUser: "admin", signIn: { connected: true } }, true)
  assert.equal(p[0].id, "admin-default"); assert.equal(p[0].fix!.action, "reset-password"); assert.doesNotMatch(JSON.stringify(p), /"password"/)
  void svc
})

test("add-user: audited first, created, put in the group, read back; with no mail the answer says how to give a password; nothing about a password is audited", async () => {
  const b = build()
  await b.svc.run({ action: "create-group", name: "family" }, "boss@example.com")
  b.st.log.length = 0
  const r = await b.svc.run({ action: "add-user", userId: "kim", email: "kim@example.com", displayName: "Kim", group: "family" }, "boss@example.com")
  assert.deepEqual(b.st.log.slice(0, 3), ["audit lldap.add-user", "createUser", "addUserToGroup"])
  assert.deepEqual(r.overview.users.find(u => u.id === "kim")!.groups, ["family"])
  assert.equal(r.resetSent, false); assert.match(r.message, /no password yet/)
  assert.doesNotMatch(JSON.stringify(b.audits), /password|PLANT/i)
  const m = build({ mail: true })
  const r2 = await m.svc.run({ action: "add-user", userId: "lee", email: "lee@example.com" }, "boss@example.com")
  assert.equal(r2.resetSent, true); assert.match(r2.message, /emailed/)
})

test("each action is audited before it runs; when the audit fails nothing is done", async () => {
  const b = build({ auditFails: true })
  for (const body of [{ action: "add-user", userId: "kim", email: "kim@example.com" }, { action: "delete-user", userId: "sam" }, { action: "create-group", name: "family" }, { action: "set-email", userId: "sam", email: "sam@example.com" }, { action: "create-sso-groups" }, { action: "reset-password", userId: "sam" }]) {
    await assert.rejects(b.svc.run(body, "x@example.com"), /database down/, body.action)
  }
  assert.deepEqual(b.st.log, [])
})

test("delete, groups, email: validated, done, read back; the administrator login cannot be deleted; bad input is refused in words", async () => {
  const b = build()
  await b.svc.run({ action: "create-sso-groups" }, "x@example.com")
  assert.equal(b.st.groups.filter(g => g.name.startsWith("hyperprox-")).length, 3)
  await b.svc.run({ action: "create-sso-groups" }, "x@example.com")
  assert.equal(b.st.groups.filter(g => g.name.startsWith("hyperprox-")).length, 3, "idempotent")
  await b.svc.run({ action: "add-to-group", userId: "sam", group: "hyperprox-viewers" }, "x@example.com")
  assert.deepEqual(b.st.users.find(u => u.id === "sam")!.groups, ["hyperprox-viewers"])
  await b.svc.run({ action: "remove-from-group", userId: "sam", group: "hyperprox-viewers" }, "x@example.com")
  assert.deepEqual(b.st.users.find(u => u.id === "sam")!.groups, [])
  await b.svc.run({ action: "set-email", userId: "sam", email: "sam@example.com" }, "x@example.com")
  assert.equal(b.st.users.find(u => u.id === "sam")!.email, "sam@example.com")
  await assert.rejects(b.svc.run({ action: "delete-user", userId: "admin" }, "x@example.com"), /login HyperProx itself uses/)
  await b.svc.run({ action: "delete-user", userId: "sam" }, "x@example.com")
  assert.ok(!b.st.users.some(u => u.id === "sam"))
  for (const bad of [{ action: "format" }, { action: "add-user", userId: "a b", email: "x@example.com" }, { action: "add-user", userId: "ok", email: "nope" }, { action: "add-to-group", userId: "ghost", group: "x" }, { action: "create-group", name: "<script>" }]) {
    await assert.rejects(b.svc.run(bad, "x@example.com"), (e: any) => e.name === "SsoPluginRefusal", JSON.stringify(bad))
  }
})

test("planted secret: it never appears in the overview, a reply, an error, or an audit row, even when LLDAP echoes it", async () => {
  const b = build()
  const out = JSON.stringify([await b.svc.overview(), (await b.svc.run({ action: "create-group", name: "g1" }, "x@example.com")).message, b.audits])
  assert.doesNotMatch(out, new RegExp(MARK))
  const bad = build({ settings: { ...SETTINGS, password: "wrong-" + MARK } })
  await assert.rejects(bad.svc.overview(), (e: any) => { assert.doesNotMatch(e.message, new RegExp(MARK)); assert.match(e.message, /did not accept the administrator login/); return true })
  const noMail = build()
  await assert.rejects(noMail.svc.run({ action: "reset-password", userId: "sam" }, "x@example.com"), (e: any) => { assert.doesNotMatch(String(e.message), new RegExp(MARK)); return true })
  // the card carries counts only
  const o = await b.svc.overview()
  assert.doesNotMatch(JSON.stringify([tileOf(o), detailOf(o)]), /sam|admin@|example\.com|lldap_admin/)
})

test("not connected: a plain 409 refusal", async () => {
  const svc = new LldapService({ io: async () => null, admin: async () => ({ user: "", weakPassword: false }), signInConnected: async () => false, audit: async () => {} })
  await assert.rejects(svc.overview(), (e: any) => e.code === "not_connected" && e.status === 409)
})

test("connect as sign-in: groups made, ldaps settings and a bind account handed back; plain ldap is refused unless allowed", async () => {
  const b = build()
  installLldapConnector(() => b.svc, async () => SETTINGS)
  const conn = ssoConnector("lldap")!
  const input = { publicUrl: "https://hyperprox.example.com", redirectUri: "https://hyperprox.example.com/api/auth/sso/oidc/callback", actor: "owner@example.com" }
  await assert.rejects(conn.connect({ ...input, body: {} }), (e: any) => e instanceof SsoConnectorRefusal && e.code === "need_bind")
  const r = await conn.connect({ ...input, body: { bindUser: "hyperprox-search", bindPassword: "bind-pw-1" } })
  assert.equal(r.ldap!.url, "ldaps://lldap.example.lan:6360")
  assert.equal(r.ldap!.bindDn, "uid=hyperprox-search,ou=people,dc=example,dc=com")
  assert.equal(r.ldap!.userBase, "ou=people,dc=example,dc=com"); assert.equal(r.ldap!.userFilter, "(uid={username})")
  assert.equal(r.ldapBindPassword, "bind-pw-1")
  assert.deepEqual(r.mapping, { admin: ["hyperprox-admins"], operator: ["hyperprox-operators"], viewer: ["hyperprox-viewers"] })
  assert.equal(b.st.groups.filter(g => g.name.startsWith("hyperprox-")).length, 3)
  const next = applyConnectorResult(DEFAULT_CONFIG, r)
  assert.equal(next.ldap.enabled, true)
  assert.doesNotMatch(r.summary, new RegExp(MARK + "|bind-pw-1"))
  const admin = await conn.connect({ ...input, body: { useAdmin: true } })
  assert.equal(admin.ldapBindPassword, MARK, "the admin login is used only when the owner ticks it, and goes to the vault")
  await b.svc.overview()
  assert.throws(() => ldapTarget({ ...SETTINGS, ldap_url: "ldap://lldap.example.lan:3890" }, {}), (e: any) => e.code === "tls_required")
  assert.deepEqual(ldapTarget({ ...SETTINGS, ldap_url: "ldap://lldap.example.lan:3890" }, { startTls: true }), { url: "ldap://lldap.example.lan:3890", startTls: true, insecure: false })
  assert.equal(ldapTarget({ ...SETTINGS, ldap_url: "ldap://lldap.example.lan:3890" }, { insecure: true }).insecure, true)
  assert.equal(ldapTarget({ url: "https://lldap.example.com" }, {}).url, "ldaps://lldap.example.com:6360")
})

test("connect: missing base DN or settings are refused in words", async () => {
  const b = build()
  installLldapConnector(() => b.svc, async () => ({ ...SETTINGS, base_dn: "" }))
  await assert.rejects(ssoConnector("lldap")!.connect({ publicUrl: "https://h.example.com", redirectUri: "x", body: { useAdmin: true }, actor: "o" }), (e: any) => e.code === "need_base_dn")
  installLldapConnector(() => b.svc, async () => ({}))
  await assert.rejects(ssoConnector("lldap")!.connect({ publicUrl: "https://h.example.com", redirectUri: "x", body: {}, actor: "o" }), (e: any) => e.code === "not_connected")
})
