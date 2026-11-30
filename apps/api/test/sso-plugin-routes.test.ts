// The three SSO plug-ins' routes through the real gate and the fake broker: roles, tokens, the confirmation sentence and
// its binding, and an SSO admin session that can read the overview but never "Connect as sign-in".
import { test, beforeEach, after } from "node:test"
import assert from "node:assert/strict"
import Fastify, { type FastifyInstance } from "fastify"
import { FakeBroker } from "./fakes/fake-broker"
import { resetLock, signIn } from "./fakes/app"
import { registerGate } from "../src/lib/gate"
import { authRoutes } from "../src/routes/auth"
import { ssoAdminRoutes } from "../src/routes/sso"
import { buildSsoPluginRoutes } from "../src/lib/sso-plugins/common"
import "../src/lib/lldap"
import "../src/lib/authentik"
import "../src/lib/authelia"
import { setBroker } from "../src/lib/vault/broker"
import { setCredentialTable } from "../src/lib/credentials"
import { setAuditSink } from "../src/lib/audit"
import { addSession, buildAuthCookie } from "../src/lib/auth"
import { MemoryApiTokenStore, setApiTokenStore, createApiToken, tokenForbidden } from "../src/lib/api-tokens"
import { requiredRole, needsConfirm, needsPassword } from "../src/lib/roles"
import { describeAction } from "../src/lib/confirm-text"
import { clearConfirms } from "../src/lib/confirm"

const ADMIN = "admin@example.com", ADMIN_PW = "admin master password"
const VIEWER = "viewer@example.com", VIEWER_PW = "viewer master password"
const broker = new FakeBroker()
broker.addUser(ADMIN, ADMIN_PW, "admin"); broker.addUser(VIEWER, VIEWER_PW, "viewer")
broker.addUser("owner@example.com", "owner master password", "owner")
const ran: string[] = []
const APPS = ["lldap", "authelia", "authentik"] as const

async function build(): Promise<FastifyInstance> {
  setBroker(broker)
  setCredentialTable({ credential: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) } })
  process.env.ENV_FILE_PATH = "/nonexistent/hyperprox-test.env"
  const app = Fastify({ logger: false })
  await registerGate(app)
  await app.register(authRoutes, { prefix: "/api/auth" })
  await app.register(ssoAdminRoutes, { prefix: "/api/sso" })
  for (const id of APPS) {
    await app.register(buildSsoPluginRoutes({ label: id, service: () => ({ overview: async () => ({ people: 2 }), run: async (b: any) => { ran.push(`${id} ${b.action}`); return { message: "done" } } }) }), { prefix: `/api/plugins/${id}` })
  }
  // A stand-in for the directory sign-in: makes an SSO session and its cookie the way the real route does.
  app.get("/api/auth/sso/providers", async (_req, reply) => {
    const sid = "sso:test-session"
    addSession({ sid, email: "carol@example.com", role: "admin", userId: "carol" })
    const token = await reply.jwtSign({ sid, email: "carol@example.com", role: "admin" }, { expiresIn: "1h" } as any)
    return { cookie: buildAuthCookie(token, 3600, {}).split(";")[0] }
  })
  await app.ready()
  return app
}
const appP = build()
let tokens: MemoryApiTokenStore
beforeEach(async () => { await resetLock(); clearConfirms(); ran.length = 0; tokens = new MemoryApiTokenStore(); setApiTokenStore(tokens); setAuditSink({ async write() {} }) })
after(async () => { await resetLock(); setApiTokenStore(null); setAuditSink(null); await (await appP).close() })
const cookieFor = async (e: string, pw: string) => { const r = await signIn(await appP, e, pw); assert.equal(r.res.statusCode, 200, r.res.body); return r.cookie }

test("rules: reads and actions are admin, actions are confirmed, tokens are refused, connect needs the master password, the card stays a viewer read", () => {
  for (const id of APPS) {
    for (const [m, p] of [["GET", `/api/plugins/${id}/overview`], ["POST", `/api/plugins/${id}/actions`]] as const) { assert.equal(requiredRole(m, p), "admin", p); assert.equal(tokenForbidden(m, p), true, p) }
    assert.equal(needsConfirm("POST", `/api/plugins/${id}/actions`), true); assert.equal(needsPassword("POST", `/api/plugins/${id}/actions`), false)
    assert.notEqual(requiredRole("GET", `/api/plugins/${id}/data`), "admin")
    assert.equal(needsPassword("POST", `/api/sso/connect/${id}`), true); assert.equal(tokenForbidden("POST", `/api/sso/connect/${id}`), true)
  }
  const say = (id: string, b: any) => describeAction("POST", `/api/plugins/${id}/actions`, `/api/plugins/${id}/actions`, {}, b)
  assert.match(say("lldap", { action: "delete-user", userId: "sam" }), /^Delete sam from LLDAP\?/)
  assert.match(say("lldap", { action: "delete-user", userId: "../x y" }), /^Delete this person from LLDAP\?/)
  assert.match(say("authelia", { action: "set-disabled", username: "sam" }), /^Disable sam in Authelia\?/)
  assert.match(say("authelia", { action: "set-disabled", username: "sam", disabled: false }), /^Enable sam in Authelia\?/)
  assert.match(say("authentik", { action: "recovery-link", userId: 5 }), /^Make a recovery link/)
  assert.match(say("authentik", { action: "create-sso-groups" }), /hyperprox-admins.*in Authentik/)
})

test("overview: viewer refused, admin reads; a token is refused by name; an action is confirmed once, bound to its body", async () => {
  const app = await appP
  for (const id of APPS) {
    assert.equal((await app.inject({ method: "GET", url: `/api/plugins/${id}/overview`, headers: { cookie: await cookieFor(VIEWER, VIEWER_PW) } })).statusCode, 403)
    const cookie = await cookieFor(ADMIN, ADMIN_PW)
    assert.equal((await app.inject({ method: "GET", url: `/api/plugins/${id}/overview`, headers: { cookie } })).json().data.people, 2)
    const { token } = await createApiToken({ name: "auto-" + id, role: "admin" }, "test", tokens)
    const t = await app.inject({ method: "GET", url: `/api/plugins/${id}/overview`, headers: { authorization: `Bearer ${token}` } })
    assert.equal(t.statusCode, 403); assert.equal(t.json().code, "token_forbidden")
    const body = { action: "create-group", name: "family" }
    const first = await app.inject({ method: "POST", url: `/api/plugins/${id}/actions`, headers: { cookie }, payload: body })
    assert.equal(first.json().code, "confirm_required"); assert.deepEqual(ran, [])
    const ok = await app.inject({ method: "POST", url: `/api/plugins/${id}/actions`, headers: { cookie, "x-hyperprox-confirm": first.json().confirm.token }, payload: body })
    assert.equal(ok.statusCode, 200, ok.body); assert.deepEqual(ran, [`${id} create-group`]); ran.length = 0
  }
})

test("an SSO admin session reads the overview but gets 403 on /api/sso/connect/<app>", async () => {
  const app = await appP
  await cookieFor("owner@example.com", "owner master password") // unlocks the vault, as a real sign-in would
  const cookie = (await app.inject({ method: "GET", url: "/api/auth/sso/providers" })).json().cookie
  for (const id of APPS) {
    assert.equal((await app.inject({ method: "GET", url: `/api/plugins/${id}/overview`, headers: { cookie } })).statusCode, 200, id)
    const r = await app.inject({ method: "POST", url: `/api/sso/connect/${id}`, headers: { cookie }, payload: {} })
    assert.equal(r.statusCode, 403, id); assert.match(r.json().code, /^(forbidden|sso_forbidden)$/, "an SSO session is never an owner, so the role check refuses it before the vault rule would")
  }
})

test("an admin who is not the owner cannot connect either (owner only), and the owner is asked for the master password", async () => {
  const app = await appP
  const admin = await cookieFor(ADMIN, ADMIN_PW)
  assert.equal((await app.inject({ method: "POST", url: "/api/sso/connect/lldap", headers: { cookie: admin }, payload: {} })).statusCode, 403)
  const owner = await cookieFor("owner@example.com", "owner master password")
  assert.equal((await app.inject({ method: "POST", url: "/api/sso/connect/lldap", headers: { cookie: owner }, payload: {} })).json().code, "reconfirm_required")
})
