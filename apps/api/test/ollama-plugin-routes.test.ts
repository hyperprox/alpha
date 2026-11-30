// The Ollama plug-in routes through the real gate and auth: who may read, that every action is an admin's act confirmed
// on the page and never an API token's, that the confirmation is bound to the exact request, and that the audit row is
// written before anything runs. A made-up Ollama stands in. Names and addresses are invented.
import { test, beforeEach, after } from "node:test"
import assert from "node:assert/strict"
import Fastify, { type FastifyInstance } from "fastify"
import { FakeBroker } from "./fakes/fake-broker"
import { resetLock, signIn } from "./fakes/app"
import { registerGate } from "../src/lib/gate"
import { authRoutes } from "../src/routes/auth"
import { buildOllamaRoutes } from "../src/routes/ollama-plugin"
import { OllamaService, MemoryBenchStore } from "../src/lib/ollama/service"
import { setBroker } from "../src/lib/vault/broker"
import { setCredentialTable } from "../src/lib/credentials"
import { setAuditSink, auditOrThrow } from "../src/lib/audit"
import { MemoryApiTokenStore, setApiTokenStore, createApiToken, tokenForbidden } from "../src/lib/api-tokens"
import { requiredRole, needsConfirm, needsPassword } from "../src/lib/roles"
import { describeAction } from "../src/lib/confirm-text"
import { clearConfirms } from "../src/lib/confirm"

const ADMIN = "admin@example.com", ADMIN_PW = "admin master password"
const OPERATOR = "operator@example.com", OPERATOR_PW = "operator master password"
const VIEWER = "viewer@example.com", VIEWER_PW = "viewer master password"
const broker = new FakeBroker()
broker.addUser(ADMIN, ADMIN_PW, "admin"); broker.addUser(OPERATOR, OPERATOR_PW, "operator"); broker.addUser(VIEWER, VIEWER_PW, "viewer")

const events: string[] = []
let auditFails = false
let tags: any
const GB = 1024 ** 3
const io = {
  async get(p: string) { if (p === "/api/version") return { version: "0.9.0" }; if (p === "/api/tags") return tags; if (p === "/api/ps") return { models: [] }; throw new Error("unexpected " + p) },
  async post() { return {} },
  async del(_p: string, b: any) { events.push(`ollama delete ${b.model}`); tags = { models: tags.models.filter((m: any) => m.name !== b.model) }; return null },
  async stream() {},
}
const svc = () => new OllamaService({
  io: async () => io as any, host: async () => ({ name: "model-box", ramBytes: 16 * GB, gpu: null, vramBytes: null }), latest: async () => null, consumers: async () => [],
  bench: new MemoryBenchStore(), canRestart: async () => false, restart: async () => {}, audit: (a, d) => auditOrThrow(a, "plugin:test", d), sleep: async () => {},
})

async function build(): Promise<FastifyInstance> {
  setBroker(broker)
  setCredentialTable({ credential: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) } })
  process.env.ENV_FILE_PATH = "/nonexistent/hyperprox-test.env"
  const app = Fastify({ logger: false })
  await registerGate(app)
  await app.register(authRoutes, { prefix: "/api/auth" })
  const s = svc()
  await app.register(buildOllamaRoutes({ service: () => s }), { prefix: "/api/plugins/ollama" })
  await app.ready()
  return app
}
const appP = build()
let tokens: MemoryApiTokenStore
beforeEach(async () => {
  await resetLock(); clearConfirms(); events.length = 0; auditFails = false
  tags = { models: [{ name: "alpha:7b", size: 4.7 * GB, details: { family: "alpha" } }] }
  tokens = new MemoryApiTokenStore(); setApiTokenStore(tokens)
  setAuditSink({ async write(r) { if (auditFails) throw new Error("database down"); events.push(`audit ${r.action}`) } })
})
after(async () => { await resetLock(); setApiTokenStore(null); setAuditSink(null); await (await appP).close() })
const cookieFor = async (email: string, pw: string) => { const r = await signIn(await appP, email, pw); assert.equal(r.res.statusCode, 200, r.res.body); return r.cookie }
const ACT = "/api/plugins/ollama/actions", OVERVIEW = "/api/plugins/ollama/overview", SHOW = "/api/plugins/ollama/show?model=alpha:7b"

test("rules: reads and actions are admin, actions are confirmed (no master password), tokens are refused, the card stays a viewer read", () => {
  for (const [m, p] of [["GET", OVERVIEW], ["GET", "/api/plugins/ollama/show"], ["POST", ACT]] as const) {
    assert.equal(requiredRole(m, p), "admin", p); assert.equal(tokenForbidden(m, p), true, p)
  }
  assert.equal(needsConfirm("POST", ACT), true); assert.equal(needsPassword("POST", ACT), false); assert.equal(needsConfirm("GET", OVERVIEW), false)
  assert.notEqual(requiredRole("GET", "/api/plugins/ollama/data"), "admin")
  const say = (b: any) => describeAction("POST", ACT, ACT, {}, b)
  assert.match(say({ action: "pull", model: "llama3.2:3b" }), /^Pull llama3\.2:3b into Ollama\?/)
  assert.match(say({ action: "delete", model: "alpha:7b" }), /^Delete alpha:7b from Ollama\?/)
  assert.match(say({ action: "unload", model: "alpha:7b" }), /^Unload alpha:7b from memory\?/)
  assert.match(say({ action: "benchmark", model: "alpha:7b" }), /^Run a short speed test on alpha:7b\?/)
  assert.match(say({ action: "restart-service" }), /^Restart the Ollama service/)
  assert.match(say({ action: "delete", model: "../../etc" }), /^Delete this model from Ollama\?/, "a name that is not a plain model name is not echoed")
})

test("overview: viewer and operator refused, admin reads it, no address in it", async () => {
  const app = await appP
  assert.ok([401, 423].includes((await app.inject({ method: "GET", url: OVERVIEW })).statusCode))
  for (const [e, pw] of [[VIEWER, VIEWER_PW], [OPERATOR, OPERATOR_PW]]) assert.equal((await app.inject({ method: "GET", url: OVERVIEW, headers: { cookie: await cookieFor(e, pw) } })).statusCode, 403)
  const ok = await app.inject({ method: "GET", url: OVERVIEW, headers: { cookie: await cookieFor(ADMIN, ADMIN_PW) } })
  assert.equal(ok.statusCode, 200, ok.body)
  assert.deepEqual([ok.json().data.version, ok.json().data.models[0].name], ["0.9.0", "alpha:7b"])
  assert.doesNotMatch(ok.body, /10\.0\.0\.|http:\/\//)
  const show = await app.inject({ method: "GET", url: SHOW, headers: { cookie: await cookieFor(ADMIN, ADMIN_PW) } })
  assert.equal(show.statusCode, 200, show.body)
})

test("an API token, even an admin's, can neither read nor act", async () => {
  const app = await appP
  await cookieFor(ADMIN, ADMIN_PW)
  const { token } = await createApiToken({ name: "auto", role: "admin" }, "test", tokens)
  for (const [method, url, payload] of [["GET", OVERVIEW], ["GET", SHOW], ["POST", ACT, { action: "delete", model: "alpha:7b" }]] as const) {
    const r = await app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload: payload as any })
    assert.equal(r.statusCode, 403, url); assert.equal(r.json().code, "token_forbidden")
  }
  assert.equal(tags.models.length, 1)
})

test("a delete: asked once it runs nothing; confirmed it is audited, then runs, bound to the exact body, single use", async () => {
  const app = await appP
  const cookie = await cookieFor(ADMIN, ADMIN_PW)
  const body = { action: "delete", model: "alpha:7b" }
  const first = await app.inject({ method: "POST", url: ACT, headers: { cookie }, payload: body })
  assert.equal(first.json().code, "confirm_required"); assert.match(first.json().confirm.summary, /^Delete alpha:7b from Ollama\?/); assert.deepEqual(events, [])
  const other = await app.inject({ method: "POST", url: ACT, headers: { cookie, "x-hyperprox-confirm": first.json().confirm.token }, payload: { action: "delete", model: "beta:1b" } })
  assert.equal(other.json().code, "confirm_required"); assert.equal(tags.models.length, 1)
  const t = (await app.inject({ method: "POST", url: ACT, headers: { cookie }, payload: body })).json().confirm.token
  const ok = await app.inject({ method: "POST", url: ACT, headers: { cookie, "x-hyperprox-confirm": t }, payload: body })
  assert.equal(ok.statusCode, 200, ok.body)
  assert.deepEqual(events, ["audit action.confirmed", "audit ollama.delete", "ollama delete alpha:7b"])
  assert.equal(tags.models.length, 0)
  assert.equal((await app.inject({ method: "POST", url: ACT, headers: { cookie, "x-hyperprox-confirm": t }, payload: body })).statusCode, 403, "single use")
})

test("a bad body is refused in plain words; when the audit cannot be written nothing is changed", async () => {
  const app = await appP
  const cookie = await cookieFor(ADMIN, ADMIN_PW)
  const confirmed = async (payload: unknown) => {
    const t = (await app.inject({ method: "POST", url: ACT, headers: { cookie }, payload: payload as any })).json().confirm.token
    return app.inject({ method: "POST", url: ACT, headers: { cookie, "x-hyperprox-confirm": t }, payload: payload as any })
  }
  for (const bad of [{ action: "format-disk", model: "a" }, { action: "pull", model: "evil.example.com/x/y" }, { action: "delete" }]) {
    const r = await confirmed(bad); assert.equal(r.statusCode, 400, JSON.stringify(bad)); assert.equal(r.json().code, "bad_request")
  }
  events.length = 0; auditFails = true
  const r = await confirmed({ action: "delete", model: "alpha:7b" })
  assert.equal(r.statusCode, 503); assert.equal(r.json().code, "audit_unavailable")
  assert.equal(tags.models.length, 1)
})

test("with no Ollama known the page gets a plain 409", async () => {
  const app = Fastify({ logger: false }); await registerGate(app); await app.register(authRoutes, { prefix: "/api/auth" })
  const s = new OllamaService({ io: async () => null, host: async () => null, latest: async () => null, consumers: async () => [], bench: new MemoryBenchStore(), canRestart: async () => false, restart: async () => {}, audit: async () => {} })
  await app.register(buildOllamaRoutes({ service: () => s }), { prefix: "/api/plugins/ollama" })
  await app.ready()
  const r = await app.inject({ method: "GET", url: OVERVIEW, headers: { cookie: (await signIn(app, ADMIN, ADMIN_PW)).cookie } })
  assert.equal(r.statusCode, 409); assert.equal(r.json().code, "not_connected")
  await app.close()
})
