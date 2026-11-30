// The LLDAP, Authelia and Authentik catalogue entries: the recipes (pinned tags, requirements, generated secrets that differ per
// run and appear nowhere a person reads), the option rules, Authentik's RAM refusal, the detection fingerprints, the setup chores
// against fake apps, and the install wizard end to end on a fake cluster. Names and addresses are made up.
import { test } from "node:test"
import assert from "node:assert/strict"
import yaml from "js-yaml"
import { findRecipe, checkOptions, CATALOGUE, CATEGORY_LABELS } from "../src/lib/catalogue"
import {
  LLDAP_RECIPE, AUTHELIA_RECIPE, AUTHENTIK_RECIPE, LLDAP_COMPOSE, AUTHELIA_COMPOSE, AUTHENTIK_COMPOSE, AUTHELIA_SCRIPT,
  LLDAP_VERSION, AUTHELIA_VERSION, AUTHENTIK_VERSION, SSO_BREAK_GLASS, checkAutheliaOptions, checkLldapOptions,
} from "../src/lib/ssoapps/recipe"
import { runSsoAppSetup } from "../src/lib/ssoapps/setup"
import { DETECT } from "../src/lib/catalogue-detect"
import { installScript } from "../src/lib/install-script"
import { previewInstall, applyPreview } from "../src/lib/catalogue-installer"
import { FakePve, deps, INPUT, settled, GB } from "./fakes/catalogue-pve"

const OWNER = "a@example.com"
const ALL = [LLDAP_RECIPE, AUTHELIA_RECIPE, AUTHENTIK_RECIPE]

// ── The recipes ─────────────────────────────────────────────────────────────

test("recipes: registered, in the Sign-in category, with the stated requirements, a plug-in link and a detection fingerprint", () => {
  for (const r of ALL) { assert.equal(findRecipe(r.id), r); assert.ok(CATALOGUE.includes(r)); assert.equal(r.category, "identity"); assert.equal(r.ssoApp, r.id) }
  assert.equal(CATEGORY_LABELS.identity, "Sign-in")
  assert.deepEqual([LLDAP_RECIPE.minimum, LLDAP_RECIPE.defaults], [{ cores: 1, memoryMb: 256, diskGb: 2 }, { cores: 1, memoryMb: 256, diskGb: 2 }])
  assert.deepEqual(AUTHELIA_RECIPE.minimum, { cores: 1, memoryMb: 256, diskGb: 2 })
  assert.deepEqual(AUTHENTIK_RECIPE.minimum, { cores: 2, memoryMb: 2048, diskGb: 10 })
  assert.equal(AUTHENTIK_RECIPE.defaults.memoryMb, 4096)
  for (const r of ALL) {
    assert.ok(r.detect && r.detect.length > 0, r.id); assert.ok(DETECT[r.id], r.id)
    assert.deepEqual(r.satisfies, { kind: "plugin", id: r.id, setting: "url" })
    const notes = r.notes!.join("\n")
    assert.match(notes, /plug-in/); assert.ok(r.notes!.includes(SSO_BREAK_GLASS)); assert.match(SSO_BREAK_GLASS, /never unlocks the vault/)
    assert.equal(r.setup, "ssoapp"); assert.equal(r.firstRun.kind, "env-admin")
    assert.ok(r.keywords!.includes("sso"))
  }
  assert.match(AUTHENTIK_RECIPE.notes!.join(" "), /2 cores, 2 GB of RAM and 10 GB.*4 GB of RAM is recommended/)
  assert.match(AUTHELIA_RECIPE.notes![0], /needs a domain and HTTPS/)
})

test("pinned tags everywhere, never latest", () => {
  const y = (s: string): any => yaml.load(s)
  assert.equal(y(LLDAP_COMPOSE).services.lldap.image, `lldap/lldap:${LLDAP_VERSION}`)
  assert.equal(y(AUTHELIA_COMPOSE).services.authelia.image, `authelia/authelia:${AUTHELIA_VERSION}`)
  assert.equal(y(AUTHELIA_COMPOSE).services.authelia.container_name, "authelia")
  const a = y(AUTHENTIK_COMPOSE).services
  assert.deepEqual(Object.keys(a), ["postgresql", "redis", "server", "worker"])
  assert.equal(a.server.image, `ghcr.io/goauthentik/server:${AUTHENTIK_VERSION}`); assert.equal(a.worker.image, a.server.image)
  for (const s of Object.values<any>(a)) assert.match(s.image, /:\d/, s.image)
  for (const t of [LLDAP_COMPOSE, AUTHELIA_COMPOSE, AUTHENTIK_COMPOSE, AUTHELIA_SCRIPT]) assert.doesNotMatch(t, /:latest|:main\b|:stable\b/)
  assert.match(AUTHELIA_SCRIPT, new RegExp(`IMAGE=authelia/authelia:${AUTHELIA_VERSION.replace(/\./g, "\\.")}`))
  assert.deepEqual(y(LLDAP_COMPOSE).services.lldap.ports, ["3890:3890", "17170:17170"])
  assert.equal(a.server.environment.AUTHENTIK_BOOTSTRAP_TOKEN, "${AUTHENTIK_BOOTSTRAP_TOKEN}")
  assert.equal(a.server.environment.AUTHENTIK_BOOTSTRAP_PASSWORD, "${AUTHENTIK_BOOTSTRAP_PASSWORD}")
  assert.equal(a.server.environment.AUTHENTIK_SECRET_KEY, "${AUTHENTIK_SECRET_KEY}")
})

test("options: LLDAP's base DN, and Authelia's https portal under its cookie domain", () => {
  assert.deepEqual(checkLldapOptions({ LLDAP_LDAP_BASE_DN: "dc=example,dc=com" }), [])
  assert.equal(checkLldapOptions({ LLDAP_LDAP_BASE_DN: "example.com" }).length, 1)
  const ok = { AUTHELIA_PORTAL_URL: "https://auth.example.com", AUTHELIA_COOKIE_DOMAIN: "example.com" }
  assert.deepEqual(checkAutheliaOptions(ok), [])
  assert.deepEqual(checkAutheliaOptions({ ...ok, AUTHELIA_PORTAL_URL: "https://example.com" }), [])
  assert.match(checkAutheliaOptions({ ...ok, AUTHELIA_PORTAL_URL: "http://auth.example.com" }).join(" "), /https:\/\//)
  assert.match(checkAutheliaOptions({ ...ok, AUTHELIA_PORTAL_URL: "https://auth.example.com/x" }).join(" "), /nothing after it/)
  assert.match(checkAutheliaOptions({ ...ok, AUTHELIA_PORTAL_URL: "https://auth.other.org" }).join(" "), /not under the cookie domain/)
  assert.match(checkAutheliaOptions({ ...ok, AUTHELIA_COOKIE_DOMAIN: "10.0.0.5" }).join(" "), /real domain/)
  assert.match(checkAutheliaOptions({ ...ok, AUTHELIA_COOKIE_DOMAIN: "localhost" }).join(" "), /real domain/)
  const v = (o: any) => checkOptions(AUTHELIA_RECIPE, { AUTHELIA_ADMIN_EMAIL: "me@example.com", ...ok, ...o })
  assert.deepEqual(v({}).errors, []); assert.equal(v({}).values.AUTHELIA_ADMIN_USER, "admin")
  assert.ok(v({ AUTHELIA_PORTAL_URL: "" }).errors.length > 0)
  assert.ok(checkOptions(AUTHENTIK_RECIPE, {}).errors.length > 0)
  assert.deepEqual(checkOptions(AUTHENTIK_RECIPE, { AUTHENTIK_BOOTSTRAP_EMAIL: "me@example.com" }).errors, [])
})

// ── Secrets: generated, different per run, nowhere a person reads ───────────

const SECRETS: Record<string, Record<string, string>> = {
  lldap: { LLDAP_LDAP_USER_PASS: "pw-secret-A", LLDAP_JWT_SECRET: "jwt-secret-A", LLDAP_KEY_SEED: "seed-secret-A", LLDAP_LDAP_BASE_DN: "dc=example,dc=com" },
  authelia: { AUTHELIA_ADMIN_PASSWORD: "pw-secret-A", AUTHELIA_JWT_SECRET: "jwt-secret-A", AUTHELIA_SESSION_SECRET: "ses-secret-A", AUTHELIA_STORAGE_KEY: "sto-secret-A", AUTHELIA_OIDC_HMAC: "hmac-secret-A", AUTHELIA_ADMIN_USER: "admin", AUTHELIA_ADMIN_EMAIL: "me@example.com", AUTHELIA_PORTAL_URL: "https://auth.example.com", AUTHELIA_COOKIE_DOMAIN: "example.com" },
  authentik: { AUTHENTIK_BOOTSTRAP_PASSWORD: "pw-secret-A", AUTHENTIK_SECRET_KEY: "key-secret-A", PG_PASS: "db-secret-A", AUTHENTIK_BOOTSTRAP_TOKEN: "tok-secret-A", AUTHENTIK_BOOTSTRAP_EMAIL: "me@example.com" },
}

test("install scripts: a secret is required, lands in the private .env (compose) or only in the exported environment (Authelia), and is in no recipe text", () => {
  for (const r of ALL) {
    assert.throws(() => installScript(r, "debian", {}), /needs /)
    const s = installScript(r, "debian", SECRETS[r.id])
    for (const text of [r.notes!.join("\n"), r.summary, r.firstLogin ?? "", JSON.stringify(r.options ?? [])]) assert.doesNotMatch(text, /-secret-A/)
    if (r.install.kind === "compose") {
      assert.match(s, /umask 077\ncat > \.env <<'HP_ENV'\n[\s\S]*secret-A[\s\S]*HP_ENV/)
      assert.doesNotMatch(r.install.compose, /secret-A/)
    } else {
      assert.match(s, /export AUTHELIA_ADMIN_PASSWORD='pw-secret-A'/)
      // Never on a command line: the password is handed to the hashing container by name, and the secrets only reach the config through the shell.
      assert.match(s, /docker run --rm -e AUTHELIA_ADMIN_PASSWORD /)
      assert.doesNotMatch(s.split("\n").filter(l => /^(docker|apt-get|curl)/.test(l)).join("\n"), /secret-A/)
    }
  }
})

test("Authelia's script: config under /opt/authelia/config, hashed admin, deny by default with the portal reachable, OIDC with HMAC and a generated key, validated before it starts", () => {
  const s = AUTHELIA_SCRIPT
  assert.match(s, /mkdir -p \/opt\/authelia\/config/)
  assert.match(s, /authelia crypto hash generate argon2 --password "\$AUTHELIA_ADMIN_PASSWORD"/)
  assert.match(s, /authelia crypto pair rsa generate --bits 2048/)
  assert.match(s, /default_policy: deny/); assert.match(s, /domain: '\$PORTAL_HOST'\n\s+policy: bypass/)
  assert.match(s, /hmac_secret: '\$AUTHELIA_OIDC_HMAC'/); assert.match(s, /jwks:\n\s+- key: \|\n\$KEYTXT/)
  assert.match(s, /encryption_key: '\$AUTHELIA_STORAGE_KEY'/); assert.match(s, /path: \/config\/db\.sqlite3/); assert.match(s, /filename: \/config\/notification\.txt/)
  assert.match(s, /authelia_url: '\$AUTHELIA_PORTAL_URL'/); assert.match(s, /domain: '\$AUTHELIA_COOKIE_DOMAIN'/)
  assert.match(s, /chmod 600/)
  assert.ok(s.indexOf("validate-config") < s.indexOf("docker compose up"))
  assert.match(s, /container_name: authelia/)
  assert.match(s, /\$argon2id\$/)
})

// ── Detection ───────────────────────────────────────────────────────────────

test("detect: each fingerprint matches its own app and nothing generic", () => {
  const ans = (status: number, body: string) => ({ status, headers: {}, body })
  const m = (id: string, a: any) => DETECT[id][0].match(a)
  assert.ok(m("lldap", ans(200, "<html><head><title>LLDAP</title></head>")))
  assert.equal(m("lldap", ans(200, "<title>Homepage</title>")), null)
  assert.ok(m("authelia", ans(200, JSON.stringify({ status: "OK", data: { username: "", authentication_level: 0, default_redirection_url: "" } }))))
  assert.equal(m("authelia", ans(200, JSON.stringify({ status: "OK" }))), null)
  assert.ok(m("authentik", ans(200, JSON.stringify({ capabilities: ["can_save_media"], cache_timeout: 300, cache_timeout_flows: 300 }))))
  assert.equal(m("authentik", ans(200, JSON.stringify({ capabilities: [] }))), null)
  assert.equal(m("authentik", ans(404, "")), null)
})

// ── Setup chores against fake apps ──────────────────────────────────────────

const steps = () => { const m: Record<string, any> = {}; return { step: (id: string) => (m[id] ??= { status: "running" }), m } }
const res = (body: unknown, status = 200) => ({ status, headers: {}, body: typeof body === "string" ? body : JSON.stringify(body) })

class FakeApp {
  seen: string[] = []; plugin: Record<string, Record<string, string>> = {}; shCode = 0; failPlugin = false; readyAfter = 0; hits = 0
  http = async (r: any) => {
    const u = new URL(r.url); this.seen.push(`${r.method} ${u.pathname}`)
    if (u.port === "17170") {
      if (u.pathname === "/auth/simple/login") return r.json.password === "pw-1" ? res({ token: "t", refreshToken: "r" }) : res({}, 401)
      return this.hits++ < this.readyAfter ? res("", 503) : res("<title>LLDAP</title>")
    }
    if (u.port === "9091") return res({ status: "OK" })
    if (u.port === "9000") {
      if (u.pathname === "/-/health/ready/") return this.hits++ < this.readyAfter ? res("", 503) : res("", 204)
      if (u.pathname === "/api/v3/core/users/me/") return r.headers?.authorization === "Bearer tok-1" ? res({ user: { username: "akadmin" } }) : res({}, 403)
    }
    return res({}, 404)
  }
  d = () => ({
    http: this.http as any, wait: async () => {},
    sh: async (script: string) => { this.seen.push("sh"); return { code: this.shCode, output: "" } },
    savePluginSettings: async (id: string, v: Record<string, string>) => { if (this.failPlugin) throw new Error(`No ${id} plug-in is present.`); this.plugin[id] = v },
    pluginSettings: async (id: string) => this.plugin[id] ?? {},
  })
}
const input = (app: any, o: any = {}) => ({ app, ip: "10.0.0.51", admin: { user: app === "authentik" ? "akadmin" : "admin", password: "pw-1" }, token: "tok-1", ...o })

test("setup: LLDAP signs the administrator in, then connects its plug-in with the address and login", async () => {
  const f = new FakeApp(); f.readyAfter = 2; const s = steps()
  const out = await runSsoAppSetup(input("lldap"), s.step, f.d())
  assert.deepEqual(out, { url: "http://10.0.0.51:17170", connected: true })
  assert.deepEqual(f.plugin.lldap, { url: "http://10.0.0.51:17170", username: "admin", password: "pw-1" })
  assert.deepEqual(Object.values(s.m).map((x: any) => x.status), ["done", "done", "done"])
  assert.doesNotMatch(JSON.stringify(s.m), /pw-1/)
  await assert.rejects(runSsoAppSetup(input("lldap", { admin: { user: "admin", password: "wrong" } }), steps().step, new FakeApp().d()), /would not sign the administrator in \(it answered 401\)/)
})

test("setup: Authentik proves the bootstrap token and connects with it; Authelia checks its container and connects with the config folder", async () => {
  const f = new FakeApp(); const s = steps()
  await runSsoAppSetup(input("authentik"), s.step, f.d())
  assert.deepEqual(f.plugin.authentik, { url: "http://10.0.0.51:9000", token: "tok-1" })
  assert.doesNotMatch(JSON.stringify(s.m), /tok-1|pw-1/)
  await assert.rejects(runSsoAppSetup(input("authentik", { token: "bad" }), steps().step, new FakeApp().d()), /refused HyperProx's bootstrap API token \(it answered 403\)/)
  await assert.rejects(runSsoAppSetup(input("authentik", { token: undefined }), steps().step, new FakeApp().d()), /bootstrap token was not kept/)
  const a = new FakeApp()
  await runSsoAppSetup(input("authelia"), steps().step, a.d())
  assert.deepEqual(a.plugin.authelia, { url: "http://10.0.0.51:9091", config_path: "/opt/authelia/config" }); assert.ok(a.seen.includes("sh"))
  const dead = new FakeApp(); dead.shCode = 1
  await assert.rejects(runSsoAppSetup(input("authelia"), steps().step, dead.d()), /not running on its configuration/)
})

test("setup: a plug-in that is missing or already connected elsewhere is said and left alone; the install stands", async () => {
  const miss = new FakeApp(); miss.failPlugin = true; const s = steps()
  const out = await runSsoAppSetup(input("lldap"), s.step, miss.d())
  assert.equal(out.connected, false); assert.equal(s.m["sso-plugin"].status, "skipped"); assert.match(s.m["sso-plugin"].detail, /installed and working.*connect it there/)
  assert.doesNotMatch(s.m["sso-plugin"].detail, /pw-1/)
  const held = new FakeApp(); held.plugin.authentik = { url: "http://10.0.0.9:9000", token: "old" }
  const s2 = steps(); const o2 = await runSsoAppSetup(input("authentik"), s2.step, held.d())
  assert.equal(o2.connected, false); assert.deepEqual(held.plugin.authentik, { url: "http://10.0.0.9:9000", token: "old" })
  assert.match(s2.m["sso-plugin"].detail, /already follows another install/)
  const never = new FakeApp(); never.readyAfter = 1e9
  await assert.rejects(runSsoAppSetup(input("lldap"), steps().step, never.d()), /did not answer within/)
})

// ── The wizard, end to end on a fake cluster ────────────────────────────────

function wizard(over: (pve: FakePve) => void = () => {}) {
  const pve = new FakePve(); over(pve); const f = new FakeApp(); const store = { plugin: {} as Record<string, Record<string, string>> }
  const scripts: string[] = []; const vault = new Map<string, Record<string, string>>()
  // The fake app accepts whatever password the install generated.
  f.http = (async (r: any) => {
    const u = new URL(r.url)
    if (u.pathname === "/auth/simple/login") return res({ token: "t" })
    if (u.pathname === "/api/v3/core/users/me/") return res({ user: { username: "akadmin" } })
    return res(u.port === "9091" ? { status: "OK" } : u.port === "9000" ? "" : "<title>LLDAP</title>", u.pathname === "/-/health/ready/" ? 204 : 200)
  }) as any
  const d = deps(pve, {
    arr: () => ({ http: f.http as any, nodeRun: async () => ({ code: 0, output: "" }), pluginSettings: async (id: string) => store.plugin[id] ?? {},
      savePluginSettings: async (id: string, v: any) => { store.plugin[id] = v }, localAddressTo: async () => null, mediaServer: async () => null }) as any,
    exec: async (o: any) => { scripts.push(o.script); return { code: 0, output: "", timedOut: false } as any },
    saveSecrets: async (c: string, p: string, v: Record<string, string>) => { vault.set(`${c}/${p}`, { ...(vault.get(`${c}/${p}`) ?? {}), ...v }) },
    readSecrets: async (c: string, p: string) => vault.get(`${c}/${p}`) ?? {}, deleteSecrets: async (c: string, p: string) => { vault.delete(`${c}/${p}`) },
    probe: async () => ({ status: 200, body: '{"status":"OK"}' }),
  })
  return { pve, store, scripts, vault, d }
}
const base = (id: string, vmid: number, size: any, options: any) => ({ ...INPUT({ recipeId: id, hostname: id, vmid, ip: `192.0.2.${vmid % 100}/24`, ...size }), options }) as any
const CASES: Array<[string, number, any, any, string[]]> = [
  ["lldap", 931, { cores: 1, memoryMb: 256, diskGb: 2 }, {}, ["admin_password", "admin_user", "jwt_secret", "key_seed"]],
  ["authelia", 932, { cores: 1, memoryMb: 256, diskGb: 2 }, { AUTHELIA_PORTAL_URL: "https://auth.example.com", AUTHELIA_COOKIE_DOMAIN: "example.com", AUTHELIA_ADMIN_EMAIL: "me@example.com" },
    ["admin_password", "admin_user", "jwt_secret", "oidc_hmac_secret", "session_secret", "storage_encryption_key"]],
  ["authentik", 933, { cores: 2, memoryMb: 4096, diskGb: 10 }, { AUTHENTIK_BOOTSTRAP_EMAIL: "me@example.com" }, ["admin_password", "admin_user", "bootstrap_token", "db_password", "secret_key"]],
]

for (const [id, vmid, size, options, keys] of CASES) {
  test(`wizard: ${id} installs in an unprivileged Docker container, every secret only in the vault and the install, the plug-in connected`, async () => {
    const w = wizard()
    const r = await previewInstall(base(id, vmid, size, options), OWNER, w.d)
    assert.deepEqual(r.errors, [], JSON.stringify(r))
    const job = await settled((await applyPreview(r.preview!.id, OWNER, w.d)).jobId)
    assert.equal(job.status, "completed", `${job.error} ${JSON.stringify(job.steps.filter(x => x.status !== "done"))}`)
    assert.equal(w.pve.creates[0].body.get("unprivileged"), "1"); assert.equal(w.pve.creates[0].body.get("features"), "nesting=1")
    const item = w.vault.get(`apps/${id}-${vmid}`)!
    assert.deepEqual(Object.keys(item).sort(), keys)
    const script = w.scripts.find(s => s.includes(id === "authelia" ? "AUTHELIA_ADMIN_PASSWORD" : "HP_ENV"))!
    assert.ok(script.includes(item.admin_password))
    assert.ok(w.store.plugin[id]?.url?.startsWith("http://192.0.2."), JSON.stringify(w.store.plugin))
    assert.deepEqual(job.connected, { plugin: id })
    assert.deepEqual(job.steps.map(s => s.id).slice(-3), ["sso-ready", "sso-check", "sso-plugin"])
    // Nothing secret in the job (its log, steps or reference) or in the plug-in-facing results.
    for (const [k, v] of Object.entries(item)) if (k !== "admin_user") assert.ok(!JSON.stringify(job).includes(v) || k === "admin_password", `${k} leaked`)
    assert.ok(!JSON.stringify(job.steps).includes(item.admin_password) && !job.log.includes(item.admin_password))
    assert.ok(!r.warnings.join(" ").includes(item.admin_password) && !JSON.stringify(r.checks).includes(item.admin_password))
    if (id === "authentik") assert.ok(!JSON.stringify(job).includes(item.bootstrap_token))
  })

  test(`wizard: two ${id} installs get different secrets`, async () => {
    const a = wizard(), b = wizard()
    for (const w of [a, b]) {
      const r = await previewInstall(base(id, vmid, size, options), OWNER, w.d)
      await settled((await applyPreview(r.preview!.id, OWNER, w.d)).jobId)
    }
    const x = a.vault.get(`apps/${id}-${vmid}`)!, y = b.vault.get(`apps/${id}-${vmid}`)!
    for (const k of keys) if (k !== "admin_user") assert.notEqual(x[k], y[k], k)
  })
}

test("wizard: a locked vault refuses each plan before anything runs", async () => {
  for (const [id, vmid, size, options] of CASES) {
    const w = wizard()
    assert.match((await previewInstall(base(id, vmid, size, options), OWNER, { ...w.d, vaultOpen: async () => false })).errors.join(" "), /vault is locked/)
  }
})

test("Authentik's RAM: refused on a node without the free memory, warned below its minimum, fine at the recommendation", async () => {
  const tight = wizard(p => { const real = p.answer.bind(p); p.answer = async (path: string, m: string, b?: string) => { const x = await real(path, m, b); return path === "/nodes" ? x.map((n: any) => n.node === "node-a" ? { ...n, maxmem: 3 * GB, mem: 2 * GB } : n) : x } })
  const r = await previewInstall(base("authentik", 933, { cores: 2, memoryMb: 4096, diskGb: 10 }, { AUTHENTIK_BOOTSTRAP_EMAIL: "me@example.com" }), OWNER, tight.d)
  assert.match(r.errors.join(" "), /node-a has 1024 MB RAM free; this needs 4096 MB/)
  const w = wizard()
  const low = await previewInstall(base("authentik", 933, { cores: 2, memoryMb: 1024, diskGb: 10 }, { AUTHENTIK_BOOTSTRAP_EMAIL: "me@example.com" }), OWNER, w.d)
  assert.match(low.warnings.join(" "), /1024 MB RAM is below the 2048 MB Authentik needs/)
  const fine = await previewInstall(base("authentik", 933, { cores: 2, memoryMb: 4096, diskGb: 10 }, { AUTHENTIK_BOOTSTRAP_EMAIL: "me@example.com" }), OWNER, w.d)
  assert.deepEqual(fine.errors, []); assert.ok(!fine.warnings.some(x => /below the/.test(x)))
})

test("wizard: Authelia without its domain and https address is refused; LLDAP and Authentik need no extra answers beyond their own", async () => {
  const w = wizard()
  const r = await previewInstall(base("authelia", 932, CASES[1][2], { AUTHELIA_ADMIN_EMAIL: "me@example.com", AUTHELIA_PORTAL_URL: "http://auth.example.com", AUTHELIA_COOKIE_DOMAIN: "example.com" }), OWNER, w.d)
  assert.match(r.errors.join(" "), /Portal address/)
  assert.deepEqual((await previewInstall(base("lldap", 931, CASES[0][2], {}), OWNER, w.d)).errors, [])
})
