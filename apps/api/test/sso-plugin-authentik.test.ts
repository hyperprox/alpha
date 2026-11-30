// The Authentik plug-in against a made-up Authentik (a fake fetch): overview and problems, each action audited first and read
// back, the recovery link returned once and never audited, a planted token that never leaks, and "Connect as sign-in".
import { test } from "node:test"
import assert from "node:assert/strict"
import { AuthentikService, failuresOf, outpostOf } from "../src/lib/authentik/service"
import { authentikIo, installAuthentikConnector } from "../src/lib/authentik"
import { ssoConnector } from "../src/lib/sso"
import { tileOf } from "../src/plugins/authentik"

const MARK = "PLANT-MARKER-ak-token-77aa"
const SETTINGS = { url: "https://auth.example.com", token: MARK }
const NOW = Date.parse("2026-06-01T12:00:00Z")

function fake(opts: { recovery?: boolean } = {}) {
  const st: any = {
    users: [{ pk: 1, username: "akadmin", name: "Admin", email: "a@example.com", is_active: true, last_login: "2026-06-01T10:00:00Z", groups: [], groups_obj: [], type: "internal" },
            { pk: 2, username: "sam", name: "Sam", email: "sam@example.com", is_active: true, last_login: null, groups: [], groups_obj: [], type: "internal" }],
    groups: [] as any[], apps: [] as any[], providers: [] as any[], log: [] as string[],
  }
  const events = Array.from({ length: 12 }, (_, i) => ({ created: new Date(NOW - i * 60_000).toISOString(), context: { username: "sam" } }))
  const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } })
  const gs = (u: any) => ({ ...u, groups_obj: st.groups.filter((g: any) => u.groups.includes(g.pk)).map((g: any) => ({ name: g.name })) })
  const fetchImpl = (async (url: string, init: any) => {
    const u = new URL(String(url)); const p = u.pathname, q = u.searchParams, m = init.method, body = init.body ? JSON.parse(init.body) : null
    if (init.headers.Authorization !== `Bearer ${MARK}`) return json(403, { detail: "bad token " + MARK })
    if (m === "GET") {
      if (p === "/api/v3/admin/version/") return json(200, { version_current: "2026.2.1" })
      if (p === "/api/v3/core/users/me/") return json(200, { user: { pk: 1 } })
      if (p === "/api/v3/core/users/") return json(200, { results: st.users.filter((x: any) => !q.get("username") || x.username === q.get("username")).map(gs) })
      const um = /^\/api\/v3\/core\/users\/(\d+)\/$/.exec(p); if (um) return json(200, gs(st.users.find((x: any) => x.pk === Number(um[1]))))
      if (p === "/api/v3/core/groups/") return json(200, { results: st.groups.filter((g: any) => !q.get("name") || g.name === q.get("name")).map((g: any) => ({ ...g, users: st.users.filter((x: any) => x.groups.includes(g.pk)).map((x: any) => x.pk) })) })
      if (p === "/api/v3/core/applications/") return json(200, { results: st.apps.filter((a: any) => !q.get("slug") || a.slug === q.get("slug")) })
      if (p === "/api/v3/events/events/") return json(200, { results: q.get("action") === "login_failed" ? events : [] })
      if (p === "/api/v3/outposts/instances/") return json(200, { results: [{ pk: "o1", name: "proxy" }] })
      if (p.endsWith("/health/")) return json(200, [{ last_seen: new Date(NOW - 3600_000).toISOString(), version: "2026.2.0", version_outdated: true }])
      if (p === "/api/v3/flows/instances/") return json(200, { results: [{ pk: "flow-1" }] })
      if (p.startsWith("/api/v3/propertymappings/")) return json(200, { results: ["openid", "email", "profile"].map(s => ({ pk: "m-" + s, scope_name: s, managed: "goauthentik.io/providers/oauth2/scope-" + s })) })
      if (p === "/api/v3/crypto/certificatekeypairs/") return json(200, { results: [{ pk: "key-1" }] })
      if (p === "/api/v3/providers/oauth2/") return json(200, { results: st.providers.filter((x: any) => x.name === q.get("name")) })
      const pm = /^\/api\/v3\/providers\/oauth2\/(\d+)\/$/.exec(p); if (pm) return json(200, st.providers.find((x: any) => x.pk === Number(pm[1])))
    }
    if (m === "POST") {
      if (p === "/api/v3/core/users/") { st.log.push("createUser"); st.users.push({ pk: 10, username: body.username, name: body.name, email: body.email, is_active: true, last_login: null, groups: body.groups ?? [], type: "internal" }); return json(201, { pk: 10 }) }
      if (p === "/api/v3/core/groups/") { st.log.push("createGroup " + body.name); st.groups.push({ pk: "g-" + body.name, name: body.name }); return json(201, {}) }
      const am = /^\/api\/v3\/core\/groups\/(.+)\/add_user\/$/.exec(p); if (am) { st.log.push("addUser"); st.users.find((x: any) => x.pk === body.pk).groups.push(decodeURIComponent(am[1])); return json(200, null) }
      const rm = /^\/api\/v3\/core\/users\/(\d+)\/recovery\/$/.exec(p); if (rm) return opts.recovery === false ? json(400, { detail: "no flow " + MARK }) : json(200, { link: "https://auth.example.com/if/flow/recovery/?token=abc" })
      if (p === "/api/v3/providers/oauth2/") { st.log.push("createProvider"); if (Array.isArray(body.redirect_uris) === false) { } st.providers.push({ pk: 7, name: body.name, client_id: "cid-123", client_secret: "csecret-456", redirect_uris: body.redirect_uris }); return json(201, { pk: 7 }) }
      if (p === "/api/v3/core/applications/") { st.log.push("createApp"); st.apps.push({ name: body.name, slug: body.slug, provider: body.provider, provider_obj: { name: "HyperProx" } }); return json(201, {}) }
    }
    if (m === "PATCH") { const um = /^\/api\/v3\/core\/users\/(\d+)\/$/.exec(p); if (um) { st.log.push("patchUser"); Object.assign(st.users.find((x: any) => x.pk === Number(um[1])), body); return json(200, {}) } }
    return json(404, { detail: "nope " + p })
  }) as unknown as typeof fetch
  return { st, fetchImpl }
}
function build(o: { auditFails?: boolean; recovery?: boolean } = {}) {
  const f = fake(o); const audits: any[] = []
  const io = authentikIo(SETTINGS, f.fetchImpl)!
  const svc = new AuthentikService({ io: async () => io, signInConnected: async () => false, now: () => NOW, audit: async (a, d) => { if (o.auditFails) throw new Error("database down"); audits.push({ a, d }); f.st.log.push("audit " + a) } })
  return { ...f, io, svc, audits }
}

test("overview: people, failures counted per name, a stale outpost, missing groups and sign-in, each problem with a fix where one exists", async () => {
  const b = build(); const o = await b.svc.overview()
  assert.equal(o.users.length, 2); assert.equal(o.failures24h[0].count, 12)
  assert.equal(o.outposts[0].outdated, true); assert.equal(o.outposts[0].healthy, false)
  const ids = o.problems.map(p => p.id)
  assert.ok(ids.includes("failures:sam") && ids.includes("outpost:proxy") && ids.includes("sso-groups") && ids.includes("signin-off"), ids.join())
  assert.equal(o.problems.find(p => p.id === "failures:sam")!.fix!.action, "set-active")
  assert.equal(o.problems.find(p => p.id === "signin-off")!.fix!.client, "connect-signin")
  assert.doesNotMatch(JSON.stringify([tileOf(o)]), /sam|example\.com/)
  assert.deepEqual(failuresOf([], NOW), []); assert.equal(outpostOf({ name: "x", healthy: true }, [], NOW).healthy, true)
})

test("actions: audited first, done, read back; a person is added to a group; deactivate; the API token's own account is refused", async () => {
  const b = build()
  await b.svc.run({ action: "create-sso-groups" }, "boss@example.com")
  await b.svc.run({ action: "create-sso-groups" }, "boss@example.com")
  assert.equal(b.st.groups.length, 3, "idempotent")
  b.st.log.length = 0
  await b.svc.run({ action: "add-user", username: "kim", email: "kim@example.com", group: "hyperprox-viewers" }, "boss@example.com")
  assert.deepEqual(b.st.log.slice(0, 2), ["audit authentik.add-user", "createUser"])
  await b.svc.run({ action: "add-to-group", userId: 2, group: "hyperprox-admins" }, "boss@example.com")
  assert.deepEqual((await b.svc.overview()).users.find(u => u.id === 2)!.groups, ["hyperprox-admins"])
  await b.svc.run({ action: "set-active", userId: 2, active: false }, "boss@example.com")
  assert.equal(b.st.users.find((u: any) => u.pk === 2).is_active, false)
  await assert.rejects(b.svc.run({ action: "set-active", userId: 1, active: false }, "boss@example.com"), /cut HyperProx off/)
  for (const bad of [{ action: "x" }, { action: "add-user", username: "a b", email: "k@example.com" }, { action: "set-active", userId: "abc" }, { action: "add-to-group", userId: 2, group: "ghost" }]) await assert.rejects(b.svc.run(bad, "x"), (e: any) => e.name === "SsoPluginRefusal")
})

test("audit failing means nothing is done", async () => {
  const b = build({ auditFails: true })
  for (const body of [{ action: "add-user", username: "kim", email: "kim@example.com" }, { action: "set-active", userId: 2, active: false }, { action: "create-group", name: "g" }, { action: "recovery-link", userId: 2 }]) await assert.rejects(b.svc.run(body, "x"), /database down/)
  assert.deepEqual(b.st.log, [])
})

test("recovery link: returned once, audited without it; planted token never leaks, even when Authentik echoes it", async () => {
  const b = build()
  const r = await b.svc.run({ action: "recovery-link", userId: 2 }, "boss@example.com")
  assert.match(r.link!, /^https:\/\/auth\.example\.com\/if\/flow\/recovery/)
  assert.doesNotMatch(JSON.stringify([b.audits, r.message, r.overview]), /recovery\/\?token|abc/)
  assert.doesNotMatch(JSON.stringify([r.overview, b.audits]), new RegExp(MARK))
  const n = build({ recovery: false })
  await assert.rejects(n.svc.run({ action: "recovery-link", userId: 2 }, "x"), (e: any) => { assert.doesNotMatch(e.message, new RegExp(MARK)); assert.match(e.message, /recovery flow/); return true })
  const bad = authentikIo({ url: SETTINGS.url, token: "wrong" }, fake().fetchImpl)!
  await assert.rejects(bad.get("/api/v3/core/users/"), (e: any) => { assert.doesNotMatch(e.message, /wrong/); return true })
})

test("connect as sign-in: provider and application made once, read back, secret returned for the vault, groups made; a second run changes nothing", async () => {
  const b = build()
  installAuthentikConnector(() => b.svc, async () => SETTINGS, () => b.io)
  const input = { publicUrl: "https://hyperprox.example.com", redirectUri: "https://hyperprox.example.com/api/auth/sso/oidc/callback", actor: "owner@example.com" }
  const r = await ssoConnector("authentik")!.connect({ ...input, body: {} })
  assert.equal(r.oidc!.issuer, "https://auth.example.com/application/o/hyperprox"); assert.equal(r.oidc!.clientId, "cid-123"); assert.equal(r.oidcClientSecret, "csecret-456"); assert.equal(r.oidc!.groupsClaim, "groups")
  assert.equal(b.st.providers.length, 1); assert.equal(b.st.apps.length, 1); assert.equal(b.st.groups.length, 3)
  assert.deepEqual(b.st.providers[0].redirect_uris, [{ matching_mode: "strict", url: input.redirectUri }])
  assert.doesNotMatch(r.summary, /csecret/)
  await ssoConnector("authentik")!.connect({ ...input, body: {} })
  assert.equal(b.st.providers.length, 1); assert.equal(b.st.apps.length, 1)
  installAuthentikConnector(() => b.svc, async () => ({ url: "http://auth.example.lan", token: MARK }), () => b.io)
  await assert.rejects(ssoConnector("authentik")!.connect({ ...input, body: {} }), (e: any) => e.code === "tls_required")
  installAuthentikConnector(() => b.svc, async () => ({}), () => null)
  await assert.rejects(ssoConnector("authentik")!.connect({ ...input, body: {} }), (e: any) => e.code === "not_connected")
})
